// Admission resource metadata shared by command policy and pre-bootstrap disk checks.
// Nearest-rank p95 of 63,482 successful targeted-validation wrapper durations
// (2026-11-13 provenance census; includes preparation/admission). Give backfills
// this measured opportunity window, then accumulate releases for the old head.
export const HEAD_RESERVATION_DELAY_MS = 1_344_000;

export const isAdmissionOverdue = ({ arrivedAt }, now) => now - arrivedAt >= HEAD_RESERVATION_DELAY_MS;

export const PREPARATION_ADMISSION_CLASSES = new Set(['native-custody', 'package-dist', 'source-asset', 'dependency-install']);
export const LEGACY_VALIDATION_ADMISSION_CLASSES = Object.freeze(['targeted-validation', 'full-validation']);
export const SOURCE_WEB_EXPORT_ADMISSION_CLASS = 'source-web-export';
export const VITEST_HEARTBEAT_RUNNER = 'packages/tests/scripts/run-vitest-with-heartbeat.mjs';
export const PLAYWRIGHT_UI_ADMISSION_CLASS = 'playwright-ui';
export const QA_BROWSER_ADMISSION_CLASS = 'qa-browser';
const PLAYWRIGHT_UI_MEMORY_KIB = 8 * 1024 * 1024;
// 2026-12-20 nl1, one managed Chromium tab: loaded cut11 App at 2,237,493,248 bytes
// cgroup memory.peak, zero swap. Round the browser-only peak to whole GiB.
const QA_BROWSER_MEMORY_KIB = 3 * 1024 * 1024;

// These browser configurations can start their own Expo web process tree.
export function resolvePlaywrightUiAdmissionClass(repositoryConfig) {
  return ['packages/tests/playwright.ui.config.mjs', 'packages/tests/playwright.voice.config.mjs']
    .includes(repositoryConfig) ? PLAYWRIGHT_UI_ADMISSION_CLASS : undefined;
}
export const COMMIT_TYPE_COHERENCE_ADMISSION_CLASS = 'gate-type-coherence';
// The existing exact-worker pool has one primary and three additional warm worktrees.
// Host memory admission further limits how many of these slots run concurrently.
export const COMMIT_TYPE_COHERENCE_WORKTREE_SLOTS = 4;
// Qualifies the reservation without changing the historical project identity.
export const COMMIT_TYPE_COHERENCE_SCOPED_PROJECT = '@scoped';

export function coherenceAdmissionProjects(projects, { scope, compilerClass }) {
  return scope === 'scoped' && compilerClass === COMMIT_TYPE_COHERENCE_ADMISSION_CLASS
    ? [COMMIT_TYPE_COHERENCE_SCOPED_PROJECT, ...projects] : projects;
}
// 2026-10-23 nl1 Linux x64 cold exports: one thread's conservative live-tree
// VmHWM sum was 8,236,000 KiB; 47 threads' concurrent RSS peak was 32,907,788
// KiB. At eight threads the larger warm-run RSS was 12,711,296 KiB. Piecewise
// interpolation retains that measured point. The 2026-10-30 finite export
// reached 11,316,692 KiB RSS and 11,723,928 KiB live-tree HWM across 105,073
// samples with no unreadable processes (SYSTEMIC-DELETE/step10-continuation-
// six-source-web-export-measurement.log). These estimates round the larger
// recorded peaks without a blanket margin (owner Q1).
export const SOURCE_WEB_EXPORT_MEMORY = Object.freeze({ serialKiB: 8236000, parallelKiB: 32907788,
  intermediateKiB: 12711296, intermediateThreads: 8, parallelThreads: 47,
  gibKiB: 1024 * 1024 });
export const SOURCE_WEB_EXPORT_MEMORY_SEGMENTS = [
  exportMemorySegment(1, SOURCE_WEB_EXPORT_MEMORY.serialKiB, SOURCE_WEB_EXPORT_MEMORY.intermediateThreads, SOURCE_WEB_EXPORT_MEMORY.intermediateKiB),
  exportMemorySegment(SOURCE_WEB_EXPORT_MEMORY.intermediateThreads, SOURCE_WEB_EXPORT_MEMORY.intermediateKiB,
    SOURCE_WEB_EXPORT_MEMORY.parallelThreads, SOURCE_WEB_EXPORT_MEMORY.parallelKiB),
];

function exportMemorySegment(startThreads, startKiB, endThreads, endKiB) {
  const denominator = endThreads - startThreads;
  const numerator = endKiB - startKiB;
  return { numerator, denominator, baseNumerator: startKiB * denominator - startThreads * numerator };
}

export function resolveSourceWebExportMemoryFloorKiB(workers) {
  const { gibKiB, intermediateThreads } = SOURCE_WEB_EXPORT_MEMORY;
  const { baseNumerator, numerator, denominator } = SOURCE_WEB_EXPORT_MEMORY_SEGMENTS[workers <= intermediateThreads ? 0 : 1];
  return Math.ceil((baseNumerator + numerator * workers) / (denominator * gibKiB)) * gibKiB;
}

// 2026-11-04 validation-floor-sizing-1104/measurements.json: successful
// cli-file, server-file and package-file runs (six each, two Linux workers).
// Nearest-rank p95 of per-run sampled tree RSS peaks; no additional margin.
// UI components have their own class and are excluded from focused calibration.
export const COMMAND_MEMORY_MEASUREMENTS = Object.freeze({
  'focused-validation': Object.freeze({ samples: 18, p95KiB: 779072, maxKiB: 779072, roundingKiB: 1024 * 1024 }),
  // nl2 controller completed-slot-memory.jsonl, 2026-12-06 19:51 UTC to 12-07 01:51 UTC.
  // Sampled process-tree RSS for 568 gate-entry-load preparations on this host.
  'gate-entry-loads': Object.freeze({ samples: 568, p95KiB: 6142208, maxKiB: 7072636, roundingKiB: 1024 * 1024 }),
  // 2026-12-08 04:04 UTC, nl2 declaration-restoration job cgroup memory.peak.
  'gate-declaration-comparison': Object.freeze({ maxKiB: 24_206_458_880 / 1024, roundingKiB: 1024 * 1024 }),
  // 2026-11-21 nl3 and nl1 completed source-reload scope peaks (38 + 16).
  'source-reload': Object.freeze({ samples: 54, maxKiB: 7472696, roundingKiB: 512 * 1024 }),
  // 2026-11-10 completed-slot-memory.jsonl across linux1, windows2-linux, nl1, nl3:
  // package-dist n=310; retain that sample count and p95 below. The newer
  // windows2-linux ensureWorkspacePackagesBuilt.mjs working set reached 7,290,444 KiB
  // (2026-12-15 03:00 UTC, identity-kernel-peaks.json). Keep the existing 0.5 GiB rounding.
  'package-dist': Object.freeze({ samples: 310, p95KiB: 4624416, maxKiB: 7290444, roundingKiB: 512 * 1024 }),
});
export const SOURCE_RELOAD_ADMISSION_CLASS = 'source-reload';
const SOURCE_RELOAD_COLD_CPU_CORES = 3; // Completed average max 1.943 cores × 1.5, rounded up.
const sourceReloadMemory = COMMAND_MEMORY_MEASUREMENTS[SOURCE_RELOAD_ADMISSION_CLASS];
const ENTRY_LOAD_MEMORY_KIB = 3 * 1024 * 1024;
const COMPILATION_COLD_MEMORY_KIB = Math.ceil(11_364_896 * 1.5 / (1024 * 1024)) * 1024 * 1024;
// Cold core charges for commands without exact destination history. Short cgroup
// cpu.stat deltas (2026-11-19 22:16Z, controller, nl1, nl3, windows2-linux):
// source-bundle 1.079 and tsrs UI 11.153. Use 1.5×, rounded up. Generic
// validation keeps 3 cores against the completed 2.946-core maximum.
// Completed cgroup averages (2026-11-20 01:14Z, nl1/nl3/windows2-linux):
// dependency-install 1.590 max (7 runs) and source-reload 1.856 max
// (4 runs), also 1.5×. Package-dist completed p95 was 2.050 cores (111
// nl3 rows, 1.308 nl1, 1.099 windows2-linux). Three cores covers p95 × 1.4
// and both the 2.547 completed max and earlier 2.552 short delta.
// Entry-loads use the validation envelope. Completed local identities replace
// cold estimates. The broker passes the selected worker count to the command.
// The 1.38-core compilation observation was single-threaded. Reserve two
// cores for that explicit mode and six for an ordinary native compile:
// four default TS7 checkers × 1.5 for front-end and runtime work.
const SINGLE_THREADED_TYPESCRIPT_CPU_CORES = 2;
const TYPESCRIPT_CPU_CORES = 6;
const ENTRY_LOAD_CPU_CORES = 3;
const COMMIT_ENTRY_CPU_CORES = 2;
// Node old space gets 75% of the job envelope. Leave 25% for other V8
// spaces, native allocations, and sibling processes in the same scope.
const NODE_OLD_SPACE_SHARE = 0.75;
const declarationComparisonMemory = COMMAND_MEMORY_MEASUREMENTS['gate-declaration-comparison'];
const declarationComparisonFloorKiB = Math.ceil(declarationComparisonMemory.maxKiB / declarationComparisonMemory.roundingKiB)
  * declarationComparisonMemory.roundingKiB;
const declarationComparisonResources = Object.freeze({
  memoryKiB: declarationComparisonFloorKiB, minimumMemoryKiB: declarationComparisonFloorKiB,
  cpuCores: TYPESCRIPT_CPU_CORES, diskClass: 'compilation',
});
export const HEAVYWEIGHT_COMMAND_RESOURCES = Object.freeze({
  // Finite daemon Plugin UI preparation uses the destination worker grant.
  // The cold core count also bounds the payload during broker succession.
  [SOURCE_RELOAD_ADMISSION_CLASS]: {
    memoryKiB: Math.ceil(sourceReloadMemory.maxKiB / sourceReloadMemory.roundingKiB) * sourceReloadMemory.roundingKiB,
    cpuCores: SOURCE_RELOAD_COLD_CPU_CORES, diskClass: 'validation', headPriority: 2,
  },
  // Owner Q1 (2026-10-29): successful measured peak rounded up to whole GiB,
  // with no blanket margin. Three loaded deployment-protocol suite runs
  // peaked at 1,825,056 KiB; validation-floor-sizing-1104/measurements.json.
  validation: { memoryKiB: 2 * 1024 * 1024, cpuCores: 3, diskClass: 'validation' },
  // Browser-owned Expo reserves at least 8 GiB at admission. On nl4 an
  // inherited compiler drove the outer slot to 102 GiB, above its 12.5 GiB
  // learned estimate. Use the broker's successful class peak when available.
  [PLAYWRIGHT_UI_ADMISSION_CLASS]: { memoryKiB: PLAYWRIGHT_UI_MEMORY_KIB,
    minimumMemoryKiB: PLAYWRIGHT_UI_MEMORY_KIB, cpuCores: 3, diskClass: 'validation',
    reservesMeasuredClassPeak: true },
  [QA_BROWSER_ADMISSION_CLASS]: { memoryKiB: QA_BROWSER_MEMORY_KIB,
    minimumMemoryKiB: QA_BROWSER_MEMORY_KIB, cpuCores: 3, diskClass: 'validation',
    reservesMeasuredClassPeak: true },
  // 2026-11-04 loaded Linux workers, focused UI/CLI/server/package files:
  // largest successful sampled tree RSS 779,072 KiB, rounded without margin.
  // validation-floor-sizing-1104/measurements.json retains all run peaks.
  'focused-validation': { memoryKiB: Math.ceil(COMMAND_MEMORY_MEASUREMENTS['focused-validation'].maxKiB / (1024 * 1024)) * 1024 * 1024, cpuCores: 1, diskClass: 'validation', focusedTest: true },
  // 2026-11-05 windows1-linux UI component trees exceeded the
  // utility-only calibration above. Round the measured peak without margin:
  // focused-vitest-reservation-1105/measure-v2.log (2,995,796 KiB RSS).
  'focused-validation-ui': { memoryKiB: 3 * 1024 * 1024, cpuCores: 1, diskClass: 'validation', focusedTest: true },
  // CLI files exceed the utility calibration: focused-vitest-reservation-1105
  // measurements.json, accountArtifactStore.test.ts 1,783,032 KiB live HWM,
  // rounded to whole GiB without margin.
  'focused-validation-cli': { memoryKiB: 2 * 1024 * 1024, cpuCores: 1, diskClass: 'validation', focusedTest: true },
  // 2026-11-04 repeated loaded entry-load runs reached 2,361,852 KiB.
  // validation-floor-sizing-1104/measurements.json; round up without margin.
  'entry-loads': { memoryKiB: ENTRY_LOAD_MEMORY_KIB, cpuCores: ENTRY_LOAD_CPU_CORES, diskClass: 'validation' },
  // The gate uses the entry-load envelope and learns its exact-tree identity separately.
  'gate-entry-loads': { memoryKiB: ENTRY_LOAD_MEMORY_KIB, cpuCores: COMMIT_ENTRY_CPU_CORES, diskClass: 'gate-entry-loads' },
  // Fresh Linux source-test processes peaked at 103,824 KiB;
  // SYSTEMIC-DELETE/step10-native-source-test-measurement.log. Only one
  // proven built-in/source-only file receives this class;
  // emitted imports, loaders, subprocesses and whole suites keep their class.
  'native-source-test': { memoryKiB: 1 * 1024 * 1024, cpuCores: 1, diskClass: 'validation' },
  // 2026-10-24 nl1 Linux/amd64, canonical custody build flags: warm reused
  // output n10 sampled tree RSS p95 31,852 KiB; fresh cached output n1 peak
  // 122,144 KiB. Current Go1.26.6 with an empty GOCACHE at GOMAXPROCS46,
  // n1 cold build: tree RSS/live-HWM 366,000 KiB (268 snapshots, max gap
  // 35.773 ms); validation-cost-1024-go-cold-corrected.jsonl retains raw
  // samples and successful terminal result. Round the peak to 1 GiB without
  // a blanket margin. Samples are not a certified maximum or cross-platform
  // calibration. Go still checks source.
  'native-custody': { memoryKiB: 1 * 1024 * 1024, cpuCores: 1, diskClass: 'package-dist', nativeOnly: true },
  // UI source assets (the atmosphere worklet core): one esbuild bundle measured
  // 2026-11-11 on the controller at ~53 MB peak RSS in ~0.1 s (n2). Round to
  // 1 GiB like native-custody; one core.
  'source-asset': { memoryKiB: 1 * 1024 * 1024, cpuCores: 1, diskClass: 'package-dist' },
  // Successful isolated Linux x64 server source bundle, 2026-11-08:
  // sampled tree RSS 11,856,864 KiB, rounded up without a blanket margin.
  // admission-floor-classes-1108/c2-isolated-source-server-measurement.json.
  'source-bundle': { memoryKiB: 12 * 1024 * 1024, cpuCores: 2, diskClass: 'source-bundle' },
  [SOURCE_WEB_EXPORT_ADMISSION_CLASS]: { memoryKiB: Math.ceil(SOURCE_WEB_EXPORT_MEMORY.parallelKiB / SOURCE_WEB_EXPORT_MEMORY.gibKiB) * SOURCE_WEB_EXPORT_MEMORY.gibKiB, cpuCores: SOURCE_WEB_EXPORT_MEMORY.intermediateThreads, diskClass: 'source-web-export' },
  // Two fresh isolated canonical dependency installs succeeded; larger live
  // tree VmHWM sum 2,374,684 KiB rounds to 3 GiB. Retained raw evidence:
  // SYSTEMIC-DELETE/step10-dependency-install{,-topological-setup}-measurement.log.
  'dependency-install': { memoryKiB: 3 * 1024 * 1024, cpuCores: 3, diskClass: 'dependency-install' },
  // A warm dist check from another identity cannot size a cold dependency build.
  'package-dist': { memoryKiB: Math.ceil(COMMAND_MEMORY_MEASUREMENTS['package-dist'].maxKiB / COMMAND_MEMORY_MEASUREMENTS['package-dist'].roundingKiB) * COMMAND_MEMORY_MEASUREMENTS['package-dist'].roundingKiB, cpuCores: 3, diskClass: 'package-dist', coldMemoryRequiresExactIdentity: true },
  // 2026-10-29 linux1 x64 strict Protocol build, n2 cold + n2 warm:
  // sampled peak tree RSS 4,482,316 KiB; live VmHWM sum 4,483,876 KiB.
  // Plus the legacy unmeasured margin rounds to 6 GiB for that workload,
  // not this shared class. Full daemon artifact builds also use this owner;
  // their historical reported 16,442,992 KiB + 1,608,848 rounds to 18 GiB.
  // Retain that envelope: its original capture is unavailable, and Protocol
  // alone cannot recalibrate the larger full-runtime workload.
  'runtime-build': { memoryKiB: 18874368, cpuCores: 4, diskClass: 'runtime-build' },
  // 2026-11-19 controller compilation class, four completed identities:
  // max dedicated-cgroup working set 11,364,896 KiB (commit type coherence).
  // No completed general-compilation rows on nl1, nl3 or windows2-linux.
  // Max × 1.5, rounded up to a whole GiB, gives a 17 GiB cold reservation.
  // Evidence: .project/tmp/P03-ADMISSION-4/cold-floor-before-controller.log.
  compilation: { memoryKiB: COMPILATION_COLD_MEMORY_KIB, cpuCores: TYPESCRIPT_CPU_CORES, diskClass: 'compilation' },
  // Controller incident, 2026-12-01 14:41Z: the native coherence child reached 35.4 GiB RSS.
  [COMMIT_TYPE_COHERENCE_ADMISSION_CLASS]: {
    memoryKiB: 36 * 1024 * 1024, cpuCores: TYPESCRIPT_CPU_CORES, diskClass: 'compilation', headPriority: 1,
  },
  // Both gate compiler steps have the ordinary cold envelope and independent history.
  'gate-package-typecheck': { memoryKiB: COMPILATION_COLD_MEMORY_KIB, cpuCores: TYPESCRIPT_CPU_CORES, diskClass: 'compilation' },
  'gate-declaration-comparison': declarationComparisonResources,
  // Final replay runs entry loads and declaration comparison serially under one slot.
  'gate-final-recheck': declarationComparisonResources,
  // A small harness in the same project cannot size an unseen full app compiler.
  'compilation-ui': { memoryKiB: 20 * 1024 * 1024, cpuCores: TYPESCRIPT_CPU_CORES, diskClass: 'compilation', coldMemoryRequiresExactIdentity: true },
  // 2026-11-27 nl3 replay, UI declaration preparation, job cgroup memory.peak.
  // Cover the simultaneous preparation and workspace builds with 20% headroom,
  // rounded up to whole GiB. Evidence: P03-GATE-DECL/ui-typecheck-nl3-process-rss.jsonl.
  'compilation-ui-tsrs': {
    memoryKiB: Math.ceil((10_678_538_240 / 1024) * 1.2 / (1024 * 1024)) * (1024 * 1024),
    cpuCores: 17, diskClass: 'compilation', coldMemoryRequiresExactIdentity: true,
  },
  'compilation-cli': { memoryKiB: 15 * 1024 * 1024, cpuCores: TYPESCRIPT_CPU_CORES, diskClass: 'compilation', coldMemoryRequiresExactIdentity: true },
  // mac3-linux U11, 2026-12-20 22:59 UTC. The Home compiler scope hit
  // 20,447,236 KiB at OOM. Round that lower bound up to whole GiB.
  // The broker adds the ordinary compiler headroom when sizing MemoryMax.
  'compilation-server': { memoryKiB: 20 * 1024 * 1024, cpuCores: TYPESCRIPT_CPU_CORES, diskClass: 'compilation', coldMemoryRequiresExactIdentity: true },
});

export function resolveNodeOldSpaceMiB(className, memoryLimitBytes = Infinity) {
  const resource = HEAVYWEIGHT_COMMAND_RESOURCES[className];
  if (!resource?.memoryKiB || resource.nativeOnly) return undefined;
  const memoryKiB = Math.min(resource.memoryKiB, memoryLimitBytes / 1024);
  return Math.floor(memoryKiB * NODE_OLD_SPACE_SHARE / 1024);
}

export function resolveHeavyweightMemoryFloorKiB(className, { workers } = {}) {
  if (className === SOURCE_WEB_EXPORT_ADMISSION_CLASS && Number.isSafeInteger(workers) && workers > 0) {
    return resolveSourceWebExportMemoryFloorKiB(workers);
  }
  return HEAVYWEIGHT_COMMAND_RESOURCES[className]?.memoryKiB ?? HEAVYWEIGHT_COMMAND_RESOURCES.compilation.memoryKiB;
}

export const COLD_ADMISSION_CPU_CORES = Object.freeze(Object.fromEntries(
  Object.entries(HEAVYWEIGHT_COMMAND_RESOURCES).map(([name, { cpuCores }]) => [name, cpuCores])));
const UNKNOWN_ADMISSION_CPU_CORES = COLD_ADMISSION_CPU_CORES['package-dist'];

// Owner ruling 2026-11-16 ("small suites local"): focused test runs placed
// on the invoking machine start without the shared admission queue. Placed
// workers and explicit admission wrappers keep their admission.
export const FOCUSED_TEST_ADMISSION_CLASSES = Object.freeze(Object.keys(HEAVYWEIGHT_COMMAND_RESOURCES)
  .filter(className => HEAVYWEIGHT_COMMAND_RESOURCES[className].focusedTest));

export function supportsFocusedTestTools(component, requiredTools) {
  return !requiredTools || (component === 'apps/cli' && requiredTools === 'go');
}

// A host broker outlives catalog edits, so the client resolves the disk shape
// from its current catalog and sends that on the wire; the broker's own
// catalog then only has to know the stable disk shapes.
export function resolveAdmissionDiskClass(className) {
  return HEAVYWEIGHT_COMMAND_RESOURCES[className]?.diskClass
    ?? (LEGACY_VALIDATION_ADMISSION_CLASSES.includes(className) ? 'validation' : className);
}

// Largest of five active exact validation phases sampled on nl3 (2026-12-19).
// This includes the materialized checkout and preparation outputs.
const measuredValidationScratchBytes = 2_352_234_496;
// Full-tree entry-load extraction on the loaded 0.3 worker, 2026-12-13.
const measuredEntryLoadScratchBytes = 1_400_000_000;

export function workerDiskAdditionalBytes(commandClass, requiredAdditionalBytes = 0, resourceClass = commandClass) {
  const diskClass = resolveAdmissionDiskClass(commandClass);
  if (diskClass === 'gate-entry-loads') return Math.max(requiredAdditionalBytes, measuredEntryLoadScratchBytes);
  // Interactive Chromium uses an installed worker, without extracting a test tree.
  if (diskClass === 'validation' && resourceClass !== QA_BROWSER_ADMISSION_CLASS) {
    return Math.max(requiredAdditionalBytes, measuredValidationScratchBytes);
  }
  return requiredAdditionalBytes;
}

export function focusedCheckoutSeedDiskBytes(count) {
  if (!Number.isSafeInteger(count) || count < 1) return;
  const bytes = count * workerDiskAdditionalBytes('validation');
  if (Number.isSafeInteger(bytes)) return bytes;
}

export function requiresAdmissionDiskWrite(commandClass, requiredAdditionalBytes, resourceClass) {
  const diskClass = resolveAdmissionDiskClass(commandClass);
  return diskClass === 'dependency-install' || diskClass === 'source-replica'
    || workerDiskAdditionalBytes(diskClass, requiredAdditionalBytes, resourceClass) > 0;
}

// Consume the compiler resolver's decision, never infer it from flags or host.
export function resolveTypeScriptAdmissionClass(admissionClass, compiler) {
  if (admissionClass === 'compilation-ui' || admissionClass === 'compilation-ui-tsrs') {
    return compiler === 'tsrs' ? 'compilation-ui-tsrs' : 'compilation-ui';
  }
  return admissionClass;
}

export function isTypeScriptCompilationClass(className) {
  return HEAVYWEIGHT_COMMAND_RESOURCES[className]?.diskClass === 'compilation';
}

export function isSingleThreadedTypeScript(args) {
  const index = args.findLastIndex(arg => /^--singlethreaded(?:=|$)/i.test(arg));
  if (index === -1) return false;
  const [, value] = args[index].toLowerCase().split('=');
  return value === undefined ? args[index + 1]?.toLowerCase() !== 'false' : value === 'true';
}

export function resolveAdmissionCpuCost(className, args = []) {
  if (isTypeScriptCompilationClass(className) && isSingleThreadedTypeScript(args)) {
    return SINGLE_THREADED_TYPESCRIPT_CPU_CORES;
  }
  return resolveColdAdmissionCpuCost(className);
}

export function resolveColdAdmissionCpuCost(className) {
  return Object.hasOwn(COLD_ADMISSION_CPU_CORES, className)
    ? COLD_ADMISSION_CPU_CORES[className] : UNKNOWN_ADMISSION_CPU_CORES;
}

export function usesElasticAdmissionWorkers(className) {
  return className === SOURCE_RELOAD_ADMISSION_CLASS || className === SOURCE_WEB_EXPORT_ADMISSION_CLASS;
}

export function resolveAdmissionCpuCores(cost, { totalCpuCores, workers, className } = {}) {
  return Math.min(totalCpuCores, (usesElasticAdmissionWorkers(className) ? workers : undefined)
    ?? (Number.isSafeInteger(cost) && cost > 0 ? cost : resolveColdAdmissionCpuCost(className)));
}

export const ADMISSION_CPU_WORKER_FLAGS = Object.freeze([
  '--test-concurrency', '--maxWorkers', '--max-workers', '--minWorkers', '--min-workers',
  '--poolOptions.threads.maxThreads', '--poolOptions.forks.maxForks',
  '--poolOptions.threads.minThreads', '--poolOptions.forks.minForks',
]);
