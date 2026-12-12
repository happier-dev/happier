# PERF-E2E journey capture (development tooling)

Use the existing UI performance audit entry point. Its `journey` and `compare`
modes delegate cross-process capture to this Stack-owned directory. The older
UI stress scenarios remain available through that entry point; both modes use
the same CDP transport and sync telemetry report owner.

## CI and local regression reporting (0.3 development)

`node scripts/pipeline/run.mjs perf-validate --baseline-ref <ref> --profile pr --out <new-directory>`
runs the same capture owner against the existing `packages/tests` isolated
full-compose stress environment and deterministic synthetic Account. The
candidate driver and comparison checkouts use their own dependencies; they do
not reuse a live stack's dependency tree, database, credentials or Agent accounts.
Current/directory bases use the existing runtime authored-input inventory plus
the stress testkit/fixture inputs for their private source capture. Git-free
worker mirrors leave source SHA and dirty status unavailable in the comparison; such a
capture cannot supply a trusted clean exact-SHA baseline artifact. Explicit
historical Git refs still require an actual Git checkout.
Private installation is followed by canonical workspace dependency builds for
the stress driver and CLI before UI export or resource startup; an installed
workspace link alone does not supply its compiled JavaScript exports.
The source-web export owner prepares UI once per side. Existing exports may be
supplied with `--baseline-ui-dir` and `--candidate-ui-dir`. The existing stress
driver reuses its own environment per side across ordered captures, with a fresh
browser each time; it never borrows a live stack's dependencies. Stateful journey
effects remain part of that declared fixed sequence, not a claim of dataset reset.

CI consumes `--baseline-results-dir <directory>` only for a trusted successful
`dev`, `main` or `v0.3` push artifact at the exact PR base SHA. The directory contains the
same `comparison.json` and relative canonical `runs/.../candidate/bundle.json`
files, not executable artifact code. Counts/bytes can compare across hosts;
historical timing is explicitly not a same-host paired ratio. With no exact-base
artifact, `--candidate-only` records all candidate observations and labels the
baseline unavailable; it does not rebuild the base or substitute a latest result.

`comparison.json` and `comparison.md` retain available counts, payload bytes,
timings, post-GC heap slope, backend/process observations and production JS/CSS
bytes. CI appends that same Markdown to its job summary and retains profiles.
Unavailable data stays explicitly unavailable, and noisy observations are labeled.
Scenario observations are informational; they do not fail releases or require
sign-off. Only owner-level contracts that reject an intentional real regression
and pass ten unchanged target-runner repeats may gate in the existing test jobs.
SQL counts and scheduler-sensitive whole-app counts remain diagnostic.

The PR profile captures authenticated startup once and J4 streaming twice per
source. J4 also measures the server API and worker, daemon, Session runner,
native holders and an authenticated Chromium running the production UI. The
Linux process snapshots report endpoint RSS and CPU time over the window. Idle
CPU is normalized per minute. Active CPU covers three concurrent fake-provider
turns while the UI observes one of them. Chromium is installed at the version
pinned by the test workspace.

For each idle or active RAM and CPU metric, compatible base captures supply a
spread equal to the largest base value minus the smallest. The summary shows
candidate minus base and raises an informational alert when an increase exceeds
that spread. A single comparable base capture supplies a delta and leaves the
spread unavailable. Capture and workload compatibility include the runtime,
hardware class and measurement recipe.

Full-profile J1 startup collects five unperturbed timing repetitions per side.
The full profile also covers cold startup, settled Home, New Session, exact
Inbox approval and the real Stop control.

The orchestrator owns `agent-qa-perf` lifecycle. This tool attaches to the
browser returned by `dev-targets browser start`; it never launches a browser,
server, daemon, Expo or Metro. Retain the browser command's TTY handle and send
it SIGINT after the round, then verify its terminal cleanup result.
Close the controller's matching `agent-browser --session <lane> --cdp <endpoint>
close` session too; warm repetitions may deliberately reuse it within the round.

```sh
node apps/ui/scripts/perf/agentBrowserUiPerfAudit.mjs journey J13 \
  --session=P0-H --cdp=http://127.0.0.1:PORT --url=RETURNED_BROWSER_URL \
  --home-selector='[data-testid="session-list-view-options-trigger"]' \
  --cache=warm --ui-mode=export --capture-mode=counts --out=.happier/qa/perf/P0-H/J13-warm-1
```

Use the current loaded Home's stable test ID if its composition differs from
that example. `--page-id=ID` is required when CDP has several page targets. Each
output directory must be new. A cold J1 needs a freshly launched, anonymous QA
browser; this tool does not delete authentication or Account state to reset it.
Validate restore with dummy stdin first. Then feed the approved dev test key
straight from its file into the command with shell stdin redirection and
`--restore-stdin`; never put the value in arguments, environment, a JSON batch,
an agent-browser fill command, or evidence. The restore subprocess is adapted
from the approved providers audit helper, suppresses locator diagnostics and
clears the field on failure. J1 warm measures authenticated reload and skips
restore. Recreate only the owned QA browser between cold repetitions.

`J13` prepares authenticated Home outside its window, then records exactly five
minutes without interaction. Cold means the browser HTTP cache is disabled and
cleared; it does not imply an empty server cache or database. Warm leaves the
browser cache enabled. Neither mode changes freshness, approvals or revocation.

Every journey explicitly selects `--capture-mode=timing|counts`. Timing sets a
pre-document diagnostic override at the canonical telemetry owner and leaves the
React fiber hook OFF. Counts turns store telemetry and the fiber hook ON, but
the existing pre-document counts override suppresses admission of the JS-thread-
lag sampler at its canonical owner. No 50ms sample or periodic sampler flush
timer runs; ordinary telemetry outside a capture is unchanged. Reload the app
after installing the override, before settling. The separately reported sampler
trace line must show zero proven fires, not a slice-subtracted substitute for OFF. Both
record CPU/network/long-task observations; count-run durations are never timing
evidence. The bundle records requested mode and observed enablement. An older UI
that cannot attest enablement fails with `RELOAD NEEDED`; only the orchestrator
refreshes the export. Use fresh cold browsers for five timing J1 repetitions,
then a separate count run for component/store attribution. Each bundle includes
B1–B8 declared report-status snapshots and actual host load before/after; report
status is not proof that another lane was actively capturing. Concurrent runs
are not a quiet-host baseline, even when percentiles can be computed.

Production captures require the stack to report `sourceUi=export` and both
server/daemon identities to have nonempty matching selected/loaded values and
live stack-owned PIDs. Configure `HAPPIER_UI_EXPORT_SOURCE_MAPS=1` before the
orchestrator's export start to generate source maps. The export
producer includes that option in its existing reuse decision. Source attribution
uses only inline map bytes supplied by CDP `Debugger.scriptParsed` for the
profile frame's script ID; decoding happens after capture, outside its
counts/profile. Script URL equality is not identity: a borrowed development
Expo can serve changed code and maps at the same URL while a capture runs.
External map URLs, including export `.map` URLs, cannot prove that pairing and
are not fetched or used for attribution. Such CPU and allocation frames retain
their generated locations (`mapped: false`); `attribution.mapFailures` gives
`external-map-pairing-unproven`. Missing script/map metadata and malformed inline
maps also carry explicit reasons. `attribution.scriptMaps` records each attempted
script's CDP hash/length and pairing basis without retaining script or map bytes.
An inline map remains tied to its original script ID across a reload, even when
the next loaded script has the same URL. See the
[CDP scriptParsed contract](https://chromedevtools.github.io/devtools-protocol/tot/Debugger/#event-scriptParsed).
Existing captures with fetched external maps do not establish source-level CPU
attribution; retain their generated CPU evidence and rerun before citing source
buckets. Enabling export maps alone does not establish a matching pair.
For component-name investigation, the orchestrator can select borrowed dev UI
and the lane uses `--ui-mode=dev`; dev timings never enter production comparison.

Bundles contain a CPU profile and mapped/generated summary, component commit
and render counts, canonical store/selector telemetry, safe network records
(initiator stacks, endpoint, body/transfer byte counts and overlapping duplicate
candidates), Socket.IO names/RPC method identifiers and frames per second,
long tasks, host load, and request/query/daemon diagnostics for the window.
The hook records its own overhead. It promotes PERF10's corrected alternate
identity rule, avoiding stale `PerformedWork` flags on unchanged children.
Store telemetry stays in `syncPerformanceTelemetry`; the canonical Zustand
storage hook reports actual notifications and per-selector evaluations/output
identity changes without changing subscription equality or storing values.
Selector events aggregate by function name, never by per-render function ids.
Anonymous inline selectors share an explicit anonymous bucket. Minified names
can change between exports and name collisions coalesce; use CPU source maps
and component evidence for callsite-level conclusions. Output identity-change
fields remain per-closure observations, not a count of component renders.

No headers, bodies, SQL parameters, credential material or socket argument values
are saved. The protocol owns capability-path redaction. A salted per-run digest
compares full request URLs/bodies without exposing them. A candidate means
overlapping equal requests, not proof of wasted work; unknown request bodies
cannot establish equality. Network transfer bytes include protocol overhead.

The same bundle/comparison also includes decoded HTTP chunk bytes from responses
completed within the window, and sent/received WebSocket message counts and
decoded payload bytes. These follow the [CDP 1.3 Network contract](https://github.com/ChromeDevTools/devtools-protocol/blob/master/json/browser_protocol.json):
`dataReceived.dataLength` counts decoded chunk bytes; `loadingFinished` supplies
encoded transfer bytes. WebSocket payloads use UTF-8 for text and base64 for all
other opcodes. The socket counts include protocol/control messages; payload bytes
exclude framing and do not establish compressed wire bytes. Missing older decoded
counters remain unavailable. All these scenario metrics remain informational
pending the required regression and unchanged-run calibration.

Server query counts are Prisma operation attempts from existing `db.*` latency
spans, not PostgreSQL physical-query counts (one Prisma operation may emit
multiple SQL statements). `db.transaction.*` phases are counted separately,
not added to those operation attempts; total DB phase records remain available.
Server spans correlate by diagnostic request ID.

The isolated stress observer's physical SQL counter is informational. A failed
probe records `null` and an unavailable reason, not zero. A delta requires valid,
nondecreasing in-window endpoints with unchanged reset/eviction metadata; outer
setup/finalization probes do not define that delta. Missing or reset SQL evidence
leaves an explicit bundle gap without discarding browser/CPU evidence. Container,
image and daemon identity checks still fail closed.

UI/server correlation uses returned request IDs where present, otherwise the
time window. Daemon diagnostics expose control completions, external Action
stages and latency spans; these are distinguished from browser RPC calls and
must not be counted as one RPC per stage. Daemon successful `/ping` probes are
intentionally suppressed by the existing logger, so their count is unavailable
from that source. Use endpoint/frame counts and the B7 investigation for intent.

Host CPU/RSS endpoint samples bracket the browser capture and include remote
command overhead; the bundle records their actual wider interval. RSS is not a
peak or retained heap. Daemon time-only log timestamps use the file date, local
timezone and observed midnight rollovers; long silent gaps spanning days cannot
be reconstructed from time-only lines. Missing sources produce explicit gaps
and an `INCOMPLETE` bundle with exit 2. A failed phase writes `failure.json` and
exits 1. No partial run supplies timing evidence. The caller still owns browser
SIGINT/cleanup after either result.

Round-4 collector details:

- Counts mode requests eight async scheduling hops with CDP
  `Debugger.setAsyncCallStackDepth`; timing explicitly requests zero. Inline
  parents and out-of-line `parentId` stacks use the same frame-only URL
  redaction. Parent lookup failure is explicit; absence of a caller is not proof
  that no caller exists. Depth is recorded in instrumentation and reset to zero
  on normal/aborted cleanup. This adds counts-mode overhead, never timing work.
- `readiness.authState` records beginning/end visible `shell`, `welcome` or
  `unknown` surfaces; `cleanup.json` records its pre-cleanup surface and the
  fresh OFF document's surface. These are DOM markers, not credential authority:
  Personal Home may retain a shell while unauthenticated. `authenticated` stays
  null. The app exposes no browser retirement/sign-out reason, so its reason
  field is explicitly null/unavailable; nothing is inferred from a welcome
  marker, URL, network error, storage or React props.

- Failed steps finalize available CPU/network/React/store/socket evidence and
  write a `FAILED`, ineligible bundle plus the original phase in `failure.json`.
  Failed bundles enter neither comparison means nor percentiles. Disconnected
  sources are recorded, not replaced by zero counters.
- `cleanup.json` separates setup/cleanup CDP phase/kind failures from saved-window
  status. Raw browser errors remain suppressed. SIGINT keeps the observer alive
  through finalization. After failure/abort, cleanup reloads the owned page with
  a temporary timing override and records actual fresh-document OFF/OFF, or an
  explicit failure. Removing injection alone cannot turn an initialized store OFF.
- Periodic counts summaries use the existing emitter's `nativeLoggingHook`
  branch and one CDP binding: export Babel removes `console.info`. Console echoes
  are not counted. Every emitted delta is summed once, including identical
  deltas; the terminal flush is only the remainder and retains the end marker.
  No product telemetry change or new export is needed for this delivery repair.
- Network starts are bracket-filtered. Records retain safe Chromium failure
  codes/cancellation/blocking/CORS identifiers, actual returned request ID,
  request/send/header/response/completion times and TTFB. Pending-at-end requests
  stay pending there even if they complete during finalization. Observed bytes
  are separate from bytes completed within the window; no extra grace timeout
  is added. `observedThroughMs` is the observation cutoff, not capture end.
  Route classes exclude fixed `active`/`metadata-upgrades` Session paths from
  exact-row comparisons. Equal fingerprints do not prove equal authority/waste.
- Prefixed multiline server traces retain scalar `transactionClass`, status/code
  and SQLSTATE; Session IDs, error messages, parameters, SQL and nested bags stay
  excluded. Browser IDs join only equal returned server request IDs. Missing
  relay mappings are not invented from proximity or independent UUIDs.
- Server/daemon collection starts a continuous source-side `tail -F` observer
  before capture through the existing configured executor/control-stdin owner.
  It reuses the same safe parser as standalone snapshots and sends projected
  records only, never raw log lines. Closing the observer drains and confirms
  its owned tails before map loading. Large maps and slow remote command setup
  must not push log reads past the debug log's short rotation horizon. Process
  samples use this same observer channel. The existing Pino emitter timestamp
  takes precedence over the later Stack tee receipt timestamp.
- `--viewport=390x844` (or a declaration's `viewport` object) sets and verifies
  CSS dimensions before capture and after each step. Observations are recorded
  even without a declaration. A declaration's `readiness` describes its actual
  ready selector; the default Home selector means shell presence only. Journey
  lanes still own hydration, fixture and full-membership scroll assertions.
- `sameWindowProcessSamples` records interior endpoints after capture begins and
  before it ends; wider outer brackets remain separately labeled. Sampling adds
  automation overhead. Shared process samples include all clients, not per-lane
  CPU/RSS, peaks or allocated DB backends. Suppressed pings cannot establish
  poll rates; missing operation/constructor counts remain unavailable.
- Current development bundles use schema 6. Comparisons keep schema versions separate as
  well as journey/cache/UI/instrumentation mode: legacy unbracketed requests,
  terminal-only telemetry and delayed rotating-log reads cannot be silently
  pooled with corrected captures. Fixed/exact Session route-class metrics are
  included in comparisons; a missing legacy metric stays unavailable.
- Clock mapping uses only coherent native `Network.requestWillBeSent`
  `wallTime`/`timestamp` pairs, including preparation traffic. There is no
  renderer `Date.now()` / `Performance.getMetrics` calibration: a queued renderer
  response is not a simultaneous sample. A request's start is its native wall
  time; its response/completion uses that request's own offset, so later pairs
  cannot shift its lifetime. Socket timestamps use the preceding native pair
  (the first pair for earlier frames), and are buffered until a pair is known.
  Missing pairs are explicit collection errors, never epoch-zero fallback.
  Network records retain original native wall/monotonic timestamps; bundle
  `clock.nativePairs` retains the raw numeric evidence and unmapped counts.
  Schema-2/3 clock-dependent membership/correlation is not certified and cannot
  generally be repaired: filtered-out starts and original native walls were not
  retained. Redo the cohort; do not pool it with schema 4. Controller shell
  durations and profile-wide CPU remain distinct from exact-window evidence.

### Backend CPU and event-loop capture

Add `--backend-profile=server,daemon` to the existing journey command, or put
`"backendProfiles": ["server", "daemon"]` in its JSON definition. Either role can
also be selected alone. This opt-in development diagnostic uses the existing
configured, colocated POSIX Node QA host and host-observer control channel.
It never starts or restarts a backend, changes its environment, or reads the
database. Windows controllers can use the configured POSIX host; a Windows
profiling worker is explicitly unsupported because this mode uses SIGUSR1.

The observer verifies each recorded PID, process incarnation, stack binding and
selected/loaded runtime before signalling it. It refuses an occupied inspector.
A short loopback CDP connection starts a process-local Node inspector Session
and a 20 ms `monitorEventLoopDelay` histogram, then releases the TCP inspector;
both processes can therefore record concurrently without changing debug ports.
Finalization reconnects to the original process, stops its profiler, removes its
monitor and memory sampler, and disconnects its Session. Control EOF or interruption also finalizes
owned captures. Runtime changes and failed cleanup produce incomplete evidence.
The implementation uses Node's [inspector API](https://nodejs.org/api/inspector.html)
and the existing Stack `summarizeProfile` reducer.

Each bundle includes `backendProfileRoles` and `backendProfiles`, with runtime
identity, exact backend window, process CPU, event-loop utilization, delay
percentiles, memory endpoints and cleanup status. The opt-in profiler samples
main-isolate JS heap and whole-process RSS every 100 ms while the event loop
can run. The reported maxima are observed samples shared by all clients.
Short allocations between samples and allocations during a blocked event
loop can escape the heap reading. Raw profiles and full CPU
summaries are saved as `server.cpuprofile`, `server-cpu-summary.json` and
`server-runtime.json`, with corresponding daemon files; `backend-profiles.json`
references them. Profiles sample the main V8 isolate; process CPU includes
native threads, and event-loop utilization is elapsed activity rather than CPU.
Backend windows bracket browser work and include attach/profiling overhead.
They measure shared processes across all clients, not one journey's exclusive
CPU. Comparisons separate role sets, and backend-profiled runs do not supply
unperturbed browser timing percentiles. Keep these artifacts private like other
CPU profiles; no request bodies, credentials or database rows are collected.

### Opt-in browser attribution and settled Home

Development schema-6 captures report transfer through this owner. Each journey's
native start/end bracket is its phase: use separate journey captures for cold,
warm, settled and busy windows. Requests belong to their start window; responses
finishing later remain pending at its end. Frames belong to their native timestamp.

`network.json.endpoints` includes request counts and body bytes, decoded body
bytes, encoded body chunks, and encoded response bytes (including headers), grouped
by method, sanitized endpoint and route class. Missing evidence is `null`; HEAD,
204 and 304 bodies are zero. Cached decoded data with zero encoded chunk evidence
does not establish zero wire-body bytes. The older `encodedBytes` aggregate retains
its observed-response convention; use the availability-aware transfer fields for
regression measurements. No raw bodies, headers or query values are saved.

`sockets.json` projects allowlisted event families, payload types and explicit
`hint`/`full` delivery alongside frame sizes. Unknown names/types stay in an
`unknown` bucket. Engine ping/pong and WebSocket control frames are separate.
Binary headers are classified, while binary attachments remain unattributed
`binary` frames; these are frame counts, not reconstructed logical messages.
WebSocket bytes are decoded payload bytes, not compressed wire-byte evidence.

`bundle.json.counts` carries `transfer.http.<method>.<route-class>.*` and
`transfer.socket.<direction>.<family>.<type>.<delivery>.*` into the existing
comparison JSON/Markdown and CI summary. Absent buckets are zero only when the
capture has `transfer.measured: 1`; unknown measurements remain `null`.
These measurements are report-only until PERFCI calibration; this adds no gate.

In the daemon-local SQLite workload, a finite statement is admitted once and
worker rows are decoded once. An ordinary SELECT and UPDATE RETURNING should
use two statement classifications total. In the retained Capture fixture,
each byte-bounded Show older page uses one SQL statement.

For SQLite Home with `HAPPIER_WEB_LATENCY_TRACE=1`, the completed HTTP trace
reports `sqliteStatementAttempts` when the request reached SQLite. The count
includes transaction framing and retries at the driver boundary. The capture
also reports the number of HTTP requests with an observed count. The sum covers
those requests and excludes startup pragmas, script batches, and activity outside
a completed HTTP request. SQL and bind values are never captured.

Pass `--profiling` (or set `"profiling": true` in the journey) to collect a
full Chrome trace, Long Animation Frames, React Performance Track measures,
sampling heap profile, root changed-key notifications and a physical socket
timeline in the same schema-6 bundle. This extends the existing collector;
ordinary timing/counts capture does not enable these diagnostic observers.
`compare` separates profiling-on/off and backend role sets, and never uses
heavily instrumented runs for timing percentiles.

`--profiling` also attributes React render causes in the browser probe, in the
bundle's probe `diagnostics` next to the other diagnostic rows. `updateRoots`
counts, per window, components that rendered (mounts excluded) under a nearest
component ancestor that did not render in that commit, keyed by a short
component path (nearest four named ancestors; generic wrappers skipped).
`updateCauses` counts `Component :: cause` where the cause is `props`
(changed props identity), the hooks whose update queue changed (`state#<index>`,
or `uSES(<getSnapshot source excerpt>)` for external stores), or
`context:<displayName>{changedKeys}`; `unknown` means none of those changed.
Only names and a sanitized 90-character source excerpt are recorded, never prop,
state or context values. The walk is counted in `hookMs`; a failed attribution
increments `attributionErrors`.

`trace.json.gz` contains sanitized trace events for `devtools.timeline`,
`disabled-by-default-devtools.timeline`, `v8.execute`, `blink.user_timing`, `viz` and
`disabled-by-default-v8.cpu_profiler`. In-page start/end marks establish the
renderer window, independently of delayed controller receipts. `profiling.json`
contains interval-unioned task, style/layout/paint and GC summaries; nested
durations must not be added. Missing marks or dropped trace data fail closed.
The trace also reports the highest observed `UpdateCounters` JS heap sample
on the measured renderer thread and the longest completed Viz `Display::DrawAndSwap`
interval in the browser window. The heap maximum is limited to samples. Viz
includes other surfaces in the same browser and covers draw/swap execution.
It does not measure waiting for presentation or prove the cause of a late frame.
The 2 GiB diagnostic trace buffer replaces Chrome's observed insufficient
200 MiB default; it is not a product resource limit.

Counts mode also enables sync telemetry's otherwise default-off 50ms JS lag
sampler. With `--profiling`, `profiling.json` reports its proven timer slices
separately at `trace.instrumentation.jsThreadLagSampler`, including its summary
flush, GC overlap and residual task occupancy/long tasks/GC. Loaded Metro factory
locations are resolved before measurement; a direct sampler module URL also
supplies ownership. Missing proof or dropped trace data is unavailable, not
zero cost. Other 50ms timers and whole tasks containing unrelated callbacks are
not assigned to the sampler. The counts probe stays enabled.

The residual is arithmetic subtraction of observed slices, **not a sampler-off
counterfactual**: induced GC outside callbacks, altered scheduling and other
diagnostic overhead remain. Raw summaries and J13 assertions are unchanged;
residuals never waive a failing idle gate or certify production CPU. Aggregate
component commit counts overlap, and neither those counts nor Scheduler Update
measures record the subscription cause of every renderer commit.

The pre-document `PerformanceObserver` preserves React's U+200B component
measures before `webReactPerformanceMeasures.ts` clears them. Only name, timing
and scalar track/group metadata are retained, never React prop/detail bags.
`react.json` holds these measures, LoAF script attribution and timestamped
changed top-level root keys. The canonical storage notification owner supplies
keys without storing values; missing source registration is unavailable, not
zero notifications. `socket-timeline.json` contains physical WebSocket events,
Engine.IO ping/pong and Socket.IO frame kinds with the existing native clock
mapping. Physical connect events alone do not prove a logical root reconnect;
request starts are in `network.json`.
The development recorder's `browser-capture.json.socketConnections` supplies
opaque per-capture connection ids, allowlisted purpose (Account, scoped-RPC,
other or unknown) and client role, observed transports including probes, upgrade outcome and
observed lifetime lower bounds. Polling request records and WebSocket frames
carry `socketConnectionId` for joining those observations. Initial polling opens
without an Engine.IO id remain unjoined. Arm the recorder before navigation and
namespace admission to observe purpose; a connection admitted before attachment
may remain unknown. Raw Engine.IO ids, query values and admission payloads stay
inside the recorder and are discarded on close. A failed WebSocket probe does
not establish that its polling connection closed.

Profiling captures also expose `browser-capture.json.socketSetup`. Its
`producerAvailable` bit reports whether the loaded UI supplied the opt-in scoped
pool observer; missing instrumentation is unavailable, not zero acquisitions.
`phases` contains only a phase, epoch timestamp and opaque joins. The UI records
entry reservation (`acquire`), retiring-entry waits, readiness and connect/admission;
CDP records successful upgrade, namespace admission (`registered`),
`rpc-register-sent` and `request-sent`. Namespace admission is distinct from reverse
method registration, and upgrade need not precede admission or the first RPC.
Polling reply bodies are not fetched, so a namespace ACK carried only by polling
has the UI's `connected` marker but no native `registered` marker.
`poolConnectionId` identifies a logical pooled Socket within one document;
`socketConnectionId` identifies its observed physical Engine connection. Private
Engine ids and origins join these inside the recorder, including WebSocket-only
Engine-open packets, and are discarded on cleanup. A logical Socket can reconnect:
events with an Engine id join exactly, while earlier events join only one
unambiguous lifetime and otherwise retain a null physical join. A new document
cannot reuse the previous document's local ordinal. Arm before the cold action
and load the current UI observer: late attachment cannot reconstruct an earlier
acquisition. Compare native handshake/namespace timestamps with the UI's
`connected` timestamp and the main-thread trace to separate transport progress
from delayed JavaScript delivery; the subsequent gap to `request-sent` also
includes Machine admission and crypto preparation. A direct HTTP route is visible
in network records, not as a Socket.IO request phase. These diagnostics add no
timer or poll and do no clock or join work without a profiling observer.

In the current development UI, `serverScopedRpcSocketPool` owns both logical
client leases and pending native acknowledgements. Releasing a client cannot
idle-retire its still-issued request, including through Socket.IO `timeout()`;
after the final acknowledgement settles, the existing five-second idle policy
applies. Explicit pool shutdown/network withdrawal still closes the transport.
Background-task sockets remain independent one-shots and close after their last
use. For a settled healthy Home, measure after finite mount reads retire: expect
zero new scoped acquisitions, recreations, polling or registrations. An aggregate
WebSocket count without its connection purpose does not identify that producer.

LoAF support is recorded rather than assumed on every browser.

`heap.heapprofile` uses 1 MiB allocation sampling, including objects collected
by major/minor GC. Its mapped function estimates cover the sampling lifecycle
(including setup/finalization), not retained heap or an exact-window allocation
rate. CPU summaries normalize signed/out-of-order sampling deltas before
clipping to the same trace window. Dev React profiling overhead remains part
of the observed trace: these are attribution captures, not production savings.

Run `journey J13-settled` with the same required attachment/cache/UI/mode
arguments as J13. It prepares populated, non-loading Home, then measures exactly
300000 ms without input. Its `bundle.assertions` requires busy time strictly
below 5%, conservatively zero long tasks, and no empty changed-key notification.
FAIL or UNAVAILABLE exits 1; ordinary missing evidence still exits 2. A failing
product assertion does not erase its capture. Missing observations cannot pass.
This reference-identity check cannot certify semantic remote changes or polling
intent; those remain owner-level evidence obligations. A no-op notification
with nonempty keys is not automatically a legitimate change. Use export runs
for CI regression baselines; dev captures are useful for React track diagnosis.

Sampling allocations do not diagnose retained closure leaks. The X2 research
recipe (warm-up, stationary repeated interactions, forced GC, V8 closure groups
by source location, then retainer inspection) is a separate informational
investigation, not a J13 gate. No retained-closure heuristic or raw heap snapshot
is enabled here: this live Account has real background inventory/history
changes, and a stationary no-new-history interaction plus safe snapshot handling
has not been established. Do not interpret allocation growth as retained growth,
copy a rounds-based threshold, or save credential-bearing heap strings into
ordinary performance bundles.

Other lanes add small JSON journey files with `id`, `intent`, `prepare` and
`steps`. Operations are `open` (optional path), `home`, `idle` (milliseconds),
`browser` (non-secret agent-browser argument array) and `restore`. `when` selects
`cold` or `warm`. Pass `--journey=PATH` for an external definition. Use real
control clicks and test IDs; keep mutation authority with the lane's brief.

```sh
node apps/ui/scripts/perf/agentBrowserUiPerfAudit.mjs compare BEFORE_DIRECTORY AFTER_DIRECTORY
```

Comparison keeps journey, cold/warm, export/dev and capture-mode groups separate. Counts are
per-run means. Timing p50/p95 use nearest rank and require at least five complete
export timing-mode runs with both instruments observed OFF on each side;
otherwise they are unavailable. Legacy unspecified-mode bundles never qualify. Inspect captured host
load and gaps before treating any comparison as a performance result.

## Running the suites

For flows that declare a `justification` in `journeys/registry.mjs`, census
suites print minimum, observed, and signed excess before the other tables.
The adjacent `*.minimum.json` file declares the fixture basis and the user or
system consumer served by each operation. Each operation records the feature,
correctness, or security obligation and the smallest request, RPC, and SQL
budgets that satisfy it. Review changes against the obligation and use the
fixture's representative payload for the byte budget.

The Deployments index minimum has the optional Requests field disabled.
With the field enabled across two admitted Environments on one collector,
the Telemetry Resource test fixture budgets a collector push for one partition
as one Environment metrics refresh and zero reads for the other partition.
An unscoped invalidation refreshes both Environments. The fixture measures
SQLite query counts at the producer in `packages/plugins/telemetry/src/resources.test.ts`.

HTTP and RPC limits match the normalized census endpoint. SQL limits match the
endpoint, physical verb, and schema table. HTTP bytes sum the request body and
the response metric selected by the ledger. RPC bytes cover the captured
outgoing frame. The usual census reports continue to show asset, preflight,
and push traffic. An out-of-budget or unmatched row exits with status 1 and
names the row and its best available call site. Unknown coverage or a SQL count
without matching fingerprints is incomplete and exits with status 2 when no
unjustified row is already proven. Timing-only runs use their normal marks.

The Session Handoff picker’s operation observation fixture expects zero snapshot
reads for publishes at unrelated Home, Account, or request addresses. The first
operation at the pending request address wakes the picker once.

On a dev/QA Home, enable `HAPPIER_SQL_TELEMETRY=1` and
`HAPPIER_SQL_TELEMETRY_FINGERPRINTS=1` to emit grouped physical statement
fingerprints on the existing `[sql-telemetry]` request log. The event includes
the server request ID, statement verb, known schema table, count, and source
site when available. Digests are scoped to one process. A correlated
`--observations` request can carry `sqlStatements` and `sqlFingerprints` from
that event. The regular SQL count response header carries only the count.

Run against a signed-in disposable browser that you own. Start it with the
Stack browser owner and supply its CDP endpoint and page ID. For named cuts,
verify the loaded Home and daemon revision and the served export before and
after each run. Pass the full verified revision and use the same fixture
name only for captures with the same seeded data, actions and measurement
configuration.

```sh
hstack perf run --suite requests --flow settings --fixture small \
  --cdp "$QA_CDP" --page-id "$QA_PAGE" --ui "$QA_UI" --server "$QA_HOME" \
  --revision "$QA_REV" --out settings.json
hstack perf run --suite bytes --flow session --fixture small \
  --cdp "$QA_CDP" --page-id "$QA_PAGE" --ui "$QA_UI" --server "$QA_HOME" \
  --session "$QA_SESSION" --revision "$QA_REV" --compare before.json
```

`requests` prints the census and individual rows. `bytes` (also accepted as
`requests,bytes`) adds the wire table. `timing` shows durations and compares available timing metrics.
`ademark` scores the registry's start and end marks. `all` prints all
available measurements. `core` selects the core journey set and reports
missing coverage. Use `--flow` for one run window. Each invocation writes a
single JSON report. Without `--out` it uses a unique file in
`.happier/qa/perf/suites`. `--compare` accepts a saved report or a Git ref
whose attested report you saved at `.happier/qa/perf/suites/<full-sha>.json`.
A timing comparison reports deltas. Use paired A/A and A/B to establish a
noise floor before drawing a timing conclusion.

Browser flows with a JSON definition execute its `prepare` steps before
recording, then its `steps` in the census window. For `open-discussion` and
`discussion-thread-reply`, bind the seeded Discussion, root message and
reply run ID as applicable in a copy of the definition. Pass that copy as
`--journey PATH` with the matching `--flow`. The requests and byte tables
come from the same window and use the explicit CDP page when supplied.

Use a fixture-bound copy for `transcriptScrollOlder`, `transcriptFindOlder`,
`newSessionDraftPickers`, `searchSeededSession`, `homeTeamsVisibilityPolicy`,
`sessionTerminalFirstOutput`, `publicPlansFixtureResponse`,
`sessionForkFromHeader` and `inboxApprovalReadback`. Repeat from
the initial state described in each definition. The Billing fixture-response
flow executes Home's configured `GET /v1/plans` and validates a seeded plan.

With `--stack`, the report joins browser CDP traffic with Home completions
from the daemon, CLI, Session host and runner in the action window. It also
includes tagged outgoing daemon RPCs. Request-only runs snapshot the named
QA stack's Home and default daemon, including on split-host stacks. The report
includes available daemon and CLI log spans, daemon event-loop freezes, and
daemon spans over 100 ms.

For a lane's own browser flow, supply `--flow qaFlow --journey PATH` with the
journey's `id` set to `qaFlow`. Set `--page-id` to the lane's signed-in disposable
page. Prepare the fixture outside the measured `steps` and end the steps with
an observable product outcome. With `HAPPIER_WEB_LATENCY_TRACE=1` on the loaded
Home and daemon, `requestDetails` preserves the Home HTTP or browser RPC
request ID. `serverTimeline.http` carries Home route durations and
`serverTimeline.rpc` maps caller IDs to target IDs with relay timings.
`daemonTimeline.spans` uses the daemon's target ID without the `rpc_` prefix.
Join by those IDs. A time window can contain concurrent activity, and a
missing ID or log record leaves that stage unmeasured.

On a registered, colocated disposable QA bed, add `--backend-profile=server,daemon`
to a CDP run for CPU and event-loop capture through the host observer.
Artifacts are written beside the report in
`REPORT.json.profiles/FLOW`. `--home-log` and `--daemon-log` can replay saved
logs or join a live CDP capture using local files that receive completions
during the journey. For live CDP, supply readable files before starting the
journey. The recorder reads them when each measured window ends. A
browser-only capture reports `wholeFlow.status: unavailable`.

The per-request table contains the normalized endpoint, process role, owner,
call site, browser initiator, available project-relative stack frames,
observed trigger, phase, byte sizes, duration and physical SQL statement count. On the selected Home,
`HAPPIER_SQL_TELEMETRY=1` emits `x-happier-sql-stats`. The recorder reads its
`sql` field by default. `--sql-header` selects an alternate header, including
legacy numeric values. Fixture-side observations can supply `sqlStatements`.
Blank cells mean unavailable. A declaration
of purpose or the time a request ran does not identify a causal trigger.

Combine `--cdp` and `--observations CAPTURE.json` to collect browser flows and
fixture-side requests in one run. Supply `fixture`, `revision` and `platform` at the top
level, and `requests` and `frames` arrays per captured flow. Session birth,
Workflow create/run, Deployment create and Sandbox/Machine create currently
consume fixture-side observations. Use first text for Session birth, saved
readback and terminal run state for Workflows, and the operational receipt for
Deployment and Sandbox/Machine create. For birth use the registry's `small`
and `large` fixtures, respectively. For whole-flow joins, include `startMs`
and `endMs` as Unix milliseconds on the Home clock. The supplied request
array should contain browser observations only. Align capture clocks and
use a dedicated fixture so concurrent traffic cannot be mistaken for flow
work. Completions are joined by request start. Allow the fixture to settle
before taking a saved log. Declared UI traffic is counted through CDP when
CDP is available. An undeclared Home row keeps its `unattributed` label.
Home byte fields come from measured response metadata where available.
Whole-flow byte comparisons use `httpBodyWire` and report missing
measurements. A missing capture is reported as `not-run`.

Machine creation and enrollment flows are fixture-side and take their capture
through `--observations`: `machineEnroll` (Add This Computer through daemon
ready), `managedMachineCreate` (managed cloud Machine through daemon ready),
`sandboxCreate` (provider Sandbox through inspect, exec and cleanup),
`teamRunnerLifecycle` (Team Runner enrollment, offer, admission and retirement)
and `machineEnrollmentVariants` (SSH, hosted, external provider and managed
wake). Each flow's `steps` name the window to capture.

Derive ceilings with the census `--write-budgets` on at least two comparable
runs. Register fixture-scoped ceilings with the journey. The suite selects the
registered budget by `--fixture` or the saved capture's fixture. Usage has cut 91
budgets for `small` and `large`. The synthetic weighted pool uses
`usage-synthetic-weighted-small` and covers only `borrowedPoolQuota`. The
standalone census uses the same lookup for saved and live captures. Use
`--budgets FILE` to check a separately calibrated capture.
Use exact Home/daemon/session-host measurements as post-commit inputs and
named-cut browser measurements for UI regressions. Deploy the registrations
through the existing rolling worker below. A registration can select a
registry-owned invariant using `journeys: ["idleVisible"]` instead of inline
budgets. A named-cut browser capture belongs in a paired inbox submission.
Exit 1 identifies an overage and exit 2 identifies missing coverage.

### Native and Tauri ADE replay

Use the approved native development client or the approved Tauri build on an
owned device or isolated desktop profile. Load the same named disposable QA
bed for each repeat. For a cold capture, terminate and relaunch the client,
then collect launch and first visible Session row marks on one clock. For a
warm switch, open both target Sessions before timing, then record the switch
action and the destination content paint. For first provider request, join
the start action to the first provider dispatch through the same launch.
Export the observed pairs with these registry keys and submit them as one
sample file.

```json
{
  "platform": "native",
  "bed": "agent-qa-perf-suite-1206-bed",
  "host": "qa-device",
  "rev": "466a68ba1971b61173974261ba4cd8252e06618b",
  "at": "2026-12-06T10:00:00.000Z",
  "flows": {
    "switch": [
      { "switchStartMs": 1000, "sessionContentPaintedMs": 1040 },
      { "switchStartMs": 2000, "sessionContentPaintedMs": 2050 }
    ]
  }
}
```

```sh
hstack perf run --suite ademark --platform native --flow switch --samples native.json
hstack perf run --suite ademark --platform tauri --flow switch --samples tauri.json
```

Set `platform` to `tauri` in the Tauri artifact. Retain the loaded build,
bed, device and clock evidence with the sample file. This replay consumes
observed marks supplied by the device capture. It does not launch a client.

## Paired timings

Run `node apps/stack/scripts/perf/perf.mjs paired CONFIG.json` on the workload
host. Set `a` and `b` to executable/argument arrays and `pairs` to the number
of independent pairs per pass. Each command prepares the same workload and
prints one finite JSON number in the same units. For composer J5 or native
re-measurements, emit one launch's median from the existing capture as that
number. Record source, device, build mode and fixture identity with the run.

The runner tests A against itself first, then A against B. It alternates AB/BA
within each pass. It reports the median of B − A, a 95% bootstrap interval
resampling whole pairs, and the 95th percentile of absolute A/A deltas as the
noise floor. The optional unsigned `seed` defaults to 24301. An interval from
fewer than two included pairs is unavailable. Use enough independent launches
for the tail of the interval to be meaningful.

Linux samples competing CPU cores over each run. The guard subtracts runner
and waited child CPU plus any dedicated, long-lived `workloadPids` in the
configuration. Supply each such process once, outside the command's child
tree. Any other local CPU, including shared services, stays in the estimate.
Pairs whose smaller load is below 80% of the larger one are flagged, retained
in the evidence and excluded from the estimates. Repeat a comparison with
insufficient balanced pairs. When CPU attribution is unavailable for every pair in a pass, the runner
labels its estimate unguarded and leaves the noise verdict unavailable. CI's same-host timing bundles share
alternation and bootstrap statistics. Historical CI baselines remain valid
for counts, and CI reports A/A as unavailable.

## ADEMark timing replay

Produce one timing row from a group of existing samples using the Stack perf CLI.

```sh
node apps/stack/scripts/perf/perf.mjs ademark \
  --bed agent-qa-perf-bed --host nl1 --n 3 --samples samples.json
```

The input JSON object contains `bed`, `host`, a full Git `rev`, the UTC capture
time `at` (the ISO string with milliseconds), `metric`, and `samples`. Capture
all repeats on the same bed, host and loaded revision. Each pair of markers
must be in milliseconds on a common clock.

| Metric | Start marker | End marker |
| --- | --- | --- |
| `A1-web-cold` | `navigationStartMs` | `firstSessionRowPaintMs` |
| `A11-warm-switch` | `switchStartMs` | `sessionContentPaintedMs` |
| `A4-first-request` | `startTapMs` | `firstProviderRequestMs` |

A successful replay emits `{metric, unit, n, p50, p90, host, rev, at}` on one
line. The percentiles use nearest rank. An invalid interval, bed or host
mismatch, or incomplete repeat count fails the replay. Replay consumes
captured intervals and does not start a QA bed or drive its browser or provider.

For a live comparison, run `ademark --paired CONFIG.json` through the same CLI.
Include `bed`, `host` and `metric` in the config. Have each measurement command
drive one independent capture, then emit the replay JSON with `--include-bed`.
The paired report retains each capture revision.

The Inbox event catalog fixture seeds plugin-event runs on two Machines.
Needs You and Mentions read zero event-catalog sections while keeping the
Updates count. Session Resource discovery still admits one manifest per Machine.
Opening Updates reuses those manifests and reads the event sections. Voice Brief
and an explicit Inbox read also consume event labels.

## Local journey history

Read the most recent correlated journeys from explicitly supplied local CLI,
daemon or Home logs.

```sh
node apps/stack/scripts/perf/perf.mjs recent --last=5 LOCAL_LOG [LOCAL_LOG ...]
```

The phase tables show times, phase labels and observed freezes over 500 ms in
each journey window. They omit correlation IDs, log paths and payloads. The
command streams the files locally and makes no network requests. Supply logs
from the same run and clock basis. An alert describes a process observation
in the window. Live capture allows up to two seconds after its timing window
for the existing freeze sampler and log tail to deliver an overlapping report.
The browser timing window stays fixed. A process that stays blocked past
collection may emit its report too late.

An uncovered interval over 100 ms between observed phases marks the journey
and the capture bundle incomplete. A journey is also incomplete if its start
or completion marker is missing. For a first answer, the text marker must
belong to the same input. Local history names the missing marker and exits 2
if it finds no correlated journeys or any displayed journey is incomplete. The J4
streaming capture requires a correlated UI action and completion for the
Session turn. Journeys can declare the expected kind in
`assertions.completeJourney`.

## Request census (per-screen and per-flow request budgets)

`request-census.mjs` is a lighter live check for repeated-request bugs. It
attaches to a QA browser you already started with `dev-targets browser start`
(through `cdp.mjs`), drives one fixed sequence and counts, per flow, server
requests by route (`METHOD /path` with ids as `:id`), socket events by
`direction event/type` (this directory's `socketFrameClassification`, plus the
change kinds of `account-change` wakes), and list or snapshot reads. The
`snapshotReads` total includes Session batches and lists, full organization
reads, Machine lists and Artifact lists. Scoped organization reads are
separate. Re-measure budgets that predate this classification on the same
workload before comparing that total.

The attribution table groups HTTP requests and outgoing Socket.IO RPCs by
flow, endpoint, process, owner, purpose and call site. Put a
`RequestOriginDeclaration` at the owning helper. For example, an owner can
declare `{ owner: 'session-list', purpose: 'read-page', callSite:
'session/transport/http/sessionsHttp.ts#fetchSessionListPage' }` with
`satisfies RequestOriginDeclaration`. Pass it via `serverFetch` options in
UI or `requestOriginHeaders(declaration)` in CLI request headers. When a
shared helper serves different callers, pass the caller's declaration or use
the existing typed reason. Oxlint warns about missing declarations at direct
calls to the canonical HTTP clients. Undeclared requests carry
`unattributed`. In development and QA the client samples one project-relative
frame outside the transport for one in sixteen such calls.

Home's existing request log projects the code labels from
`x-happier-request-origin`. The client reuses a known existing trace when
available. No trace IDs added by the origin record, headers, bodies, query
values or text are saved in the census. Browser requests carry the header
on same-origin Homes and to the exact opted-in QA Home. Ordinary
cross-origin browser requests preserve legacy Home preflight behavior. The
census can still sample the browser initiator stack in that case.

Repeated requests are counted within a measured journey. Fan-out highlights
distinct read targets on the same item route. Three or more matching reads
inside a verified open push-channel interval flag a polling candidate.
A separate after-socket signal uses matching GET responses. These counts
establish timing or repetition. They leave the triggering callback unknown.
A critical read counts as unused before usable when its consumer recorded
that it discarded the result or first used it after the usable boundary. The presentation says
`unobserved` where that evidence is absent.

Use the same summarizer for local multi-process evidence. Pass
`--observations=capture.json --out=run.json` with
`{ "flows": { "birth": { "requests": [], "frames": [], "pushWindows": [] } } }`.
A request row can carry `method`, `url`, `process`, `origin` (the wire value
or structured code record), `timestamp`, and an optional capture-local
`fingerprint` and `journeyId`. Supply `fingerprint: null` when an already
redacted row lacks exact identity. Push windows carry `process`,
`openedAt`, and optional `closedAt`. An authoritative consumer can supply
`disposition: { criticalPath: true, outcome: 'used' | 'discarded', timestamp }`
on its request row, and the flow can supply `usableAt` from its existing
journey instrumentation. Put these timestamps on the same clock. The
browser path observes WebSocket RPC frames, with Engine.IO long-polling RPC
attribution requiring fixture-side observations.

Observation rows can also carry `durationMs`, `requestBytes`, `encodedBytes`,
`decodedBytes`, and proxy `responseBodyWireBytes`. Attribution groups sum
these measurements and record how many rows supplied each field. Proxy
body-wire budget totals require a measurement on every request in the group.

It also installs this directory's PERF probe (`browser-probe.js`, counts mode)
on every document, so each flow records React `commits` and `renders` (budgeted
totals), long-task `blockedMs` and the most-rendered components; `--attribution`
adds the probe's update roots. The probe counts from the next document load, so
in-app flows need a load flow (`cold`/`revisit`) after attaching.

Run a single named flow in a signed-in disposable browser and save its
request rows as JSON with the same command that prints the tables:

```sh
node apps/stack/scripts/perf/request-census.mjs --flows=settings --requests \
  --cdp="$QA_CDP" --page-id="$QA_PAGE" --ui="$QA_UI" --server="$QA_HOME" --out=settings.json
```

A named in-app flow loads authenticated Home before starting the measured
window. `cold` includes the document load. `--requests` adds one row per
HTTP request or observed outgoing WebSocket RPC in observation order. The
JSON rows are under `flows.<name>.requestDetails`. They include the
normalized endpoint, process, declared owner and purpose, and code-only
call site. The browser attempts a project-relative CDP frame for undeclared
calls. The phase marks the action or its settling window. CDP's initiator
type (for example `script`) records how the HTTP request started. Collectors
that observe a causal trigger can pass its code separately as `trigger`,
along with an observed `phase` and `initiator` in `--observations` rows.
Missing evidence appears as `unobserved` or `unattributed`.

Flows: `cold` (cache disabled), `revisit` (reload), `idle60` (Home, 60 s), the
screens `settings`, `notifications`, `store` (`/plugins`), `projects`, `inbox`,
`newSession`, `session`, `home` (in-app return), then on the Session `turn`
(one short turn), `stop` (Stop mid-turn) and `sendAfterStop`. A screen window
ends after 3 s without a new server request (`--quiet-ms`, `--max-ms`); a document load waits for the app shell up to `--boot-ms` (default 10 min: a cold dev bundle on a loaded host takes minutes). Turn
flows need `--session=<id>` of an idle Session whose Agent can answer.

```sh
node apps/stack/scripts/perf/request-census.mjs --cdp=http://127.0.0.1:PORT --page-id=PAGE \
  --ui=QA_UI_ORIGIN --server=QA_SERVER_ORIGIN --session=SESSION_ID \
  --out=run.json --budgets=apps/stack/scripts/perf/census/budgets.json
```

Exit 1 when any flow total, route or socket key is above its budget (a key
without a budget has budget 0) or a budgeted flow did not run. Budgets are the
accepted measured counts on the bed recorded in `census/budgets.json`; they are
workload-dependent, so compare only on an equivalent bed (fresh Account, one
Muse Machine, one Session). Lower a budget with
`--write-budgets=census/budgets.json --runs=a.json,b.json` after a confirmed
decrease; raising one is a reviewed decision, not a refresh. `--input=run.json`
re-checks a saved run. With `--budgets`, pass `--commit-range=BASE..HEAD`
to include the tested commit range and observed delta in each RED budget row.
Saved proxy captures can also budget `bytes.httpBodyWire` and
`routeBytes[route].bodyWire`. Those count response-body bytes on the wire
without headers and require a baseline measured by the same proxy.
Like the journeys above, this is a development QA
check, not a CI gate.

The post-commit verifier rechecks a pair supplied by the fixture custodian.
Use the verifier state directory (`HAPPIER_COMMIT_TYPECHECK_DIR` when set)
and atomically publish a uniquely named JSON file into `census/inbox/`.
Set `base` and `head` to the corresponding saved census objects with
`revision` (the full loaded commit SHA) and `fixture` (the shared fixture ID)
added to each. Set `journeys` to the names of the registered budgets, or
`budgets` to separately calibrated budgets with the same ID in `bed`. The two
captures and budgets must contain the same flow names.
Confirm the loaded runtime and record its proof before publishing the pair.

The commit hook kicks the census separately from compiler work. For a fixture
that arrives after its commit, run
`node scripts/workspaces/commitPackageTypecheck.mjs --rolling-census` on
the controller. The worker visits landed candidate revisions newest first and
writes one result per input under `census/results/`. A failed capture is
reported as `INCOMPLETE`. Publish a corrected pair under a fresh filename.

For automatic replay, register each disposable fixture in
`census/fixtures/<fixture-id>.json` in the same verifier state directory. Use
`base` and `budgets` as above and supply `replay` as an argv array whose first
element is the absolute path of a custodian-operated replay executable. The
worker appends three arguments in order: the selected full landed revision,
fixture ID, and a temporary capture output path. The executable runs the
existing journey fixtures, verifies the loaded revision, and writes the
saved census object at that path. It must exit nonzero when fixture setup or
revision verification fails. Keep credentials inside the fixture's locator
and out of argv and capture files.

Run the existing journey driver with `--stack=agent-qa-<lane>-bed` to use a
registered disposable QA bed. Use that bed's shared Expo URL with
`happier_hmr=0` and its `server` parameter. Direct journey routes preserve
the server selection in the starting URL.

The existing post-commit kick starts census replay under its separate worker
lock. To replay every commit, set `replayAfter` in the fixture registration to
the full landed first-parent revision at enrollment. The worker attempts each
subsequent revision in order, even when several commits arrive before it starts.
The calibration revision may precede enrollment. Registrations without
`replayAfter` still select the latest landed head at admission. Use an admitted
worker that can supply the exact loaded roles for each revision. A superseded
revision that the worker cannot load produces an `INCOMPLETE` verdict.
The worker publishes base/head pairs through the same inbox and posts endpoint
RED rows with the exact commit range, request delta and observed caller.
Run `--rolling-census` after publishing a registration to process its backlog.

Add `--response-bytes=httpDecoded`, `--response-bytes=httpEncoded`, or both
comma-separated when generating ceilings from comparable captures. The
checker reports overages for the flow total and individual endpoints.
`httpDecoded` measures decoded response bodies. `httpEncoded` measures
encoded responses including headers. Generation takes the observed maximum
for each metric. Record any additional noise allowance with the fixture
basis. A capture missing a required byte measurement reports `NOT RUN`.

Use `--request-waste=repeatReadsAfterSocket` together with `--write-budgets` to
derive per-endpoint ceilings for identical GET responses after a socket event.
This catches repeated reads when the total for an endpoint is flat. Use matched
captures with the same digest and socket instrumentation. The RED row gives
the endpoint delta and the observed caller labels. Request order in this signal
cannot identify which callback caused a repeat.

On a disposable fixture with no authored row changes, use the existing
`idleVisible` census with its five-minute window. Use `{ "idleMs": 300000 }` as
that flow's budget. All application HTTP routes and observed outgoing Socket.IO
RPCs have a ceiling of zero. Engine.IO transport HTTP is excluded. RPCs carried
over Engine.IO long-polling require the fixture-side observations described
above. The checker requires both the requested five-minute window and its
recorded duration. Keep the fixture's controlled exact-row changes in a
separate replay with joined change evidence and measured endpoint ceilings.
A live shared Account receiving unrelated changes cannot calibrate idle budgets.

For Machine capabilities, the registration fixture expects zero passive Agent
preflight adapter resolutions for unrelated detects. Detecting two managed
dependencies in one admitted group expects one daemon runtime lease.

### Bytes on the wire (P03-NET-BYTES)

Every flow also records what crossed the network, without keeping any body:
request bodies up; per route the response wire bytes (headers plus compressed
body, CDP `encodedDataLength`) and decoded bytes; CORS preflights (count and
bytes; a cross-origin UI preflights every distinct authorized URL); static
assets (count, cache hits, wire and decoded bytes); Socket.IO frames and bytes
per direction and per `event/type`; responses whose body equals an earlier one
for the same route in the flow (a SHA-256 prefix is compared and discarded);
and, for received text frames of 1 KiB or more, what permessage-deflate would
send per message and with a shared context (the server does not negotiate it
today, so frame length is the wire size). A second table prints these.

Further flows: `search` (`/search?q=message`), `scrollBack` (20 wheel steps up
in the open transcript), `switch` (to `--session-2` and back), `idleVisible`
and `idleHidden` (Home for `--idle-ms`, default 5 min; hidden = the page's own
visibility override plus `visibilitychange`, because headless Chromium keeps a
background tab visible), `resume` (hidden for `--away-ms`, then only the return
is counted), `workflows`, `workflow` (`--workflow=<id>`), `workflowRun`
(`--workflow-run=<runId>`), `machine`, `machineProcesses` and `machineServices`
(`--machine=<machineId>`; each opens its named tab, because the page otherwise
reopens the tab the browser last used), `machineUpdates`, `machineActivity`,
`machineAdd`, `sessionShort` (`--session-short=<id>`) and `stream`
(sends the fake Claude's `lsl 1 200 30` long-stream prompt, or `--stream-prompt`,
so bytes per streamed delta are known; `firstTextMs` is send → first streamed
text). `--throttle=3gslow|3g|4g|slow4g` applies WebPageTest connectivity
profiles, or Chrome DevTools' "Slow 4G", through Chrome network emulation (HTTP
and WebSocket); `readyMs` is the time to the flow's readiness element (app
shell, or the Session composer) and `firstRowMs` the time to the first visible
transcript row. The bytes table also gives the largest received frame and how
many reach 1 KiB.
`--shapes` adds per-route and per-socket-type byte weights of each JSON field
path (names and sizes only, id-like map keys folded to `:id`) to find fields
that are sent but never read.
