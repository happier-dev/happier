import { readPlacedStackControl } from '../../runtime/shared/source_selection_rollback.mjs';
import { resolveStackSourceRuntimeDir } from '../../runtime/shared/runtime_paths.mjs';
import { RETAINED_QA_CUTS_ENV } from '../../stack/qa_green.mjs';
import { projectRemoteGuestCliPayloadEnvironment } from '../../runtime/shared/source_bundle_record.mjs';
export { projectRemoteGuestCliPayloadEnvironment };
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync, writeSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildStackStableScopeId } from '../auth/stable_scope_id.mjs';
import { decodeJwtPayloadUnsafe } from '../auth/decode_jwt_payload_unsafe.mjs';
import { REQUIRED_MANAGED_LIMA_GUEST_TOOLCHAIN } from '../managed_lima/guest_toolchain.mjs';
import { DEFAULT_LOAD_PROBE_TTL_MS } from './config.mjs';
import { resolveRemoteStackStorageDir } from './stack_paths.mjs';
import { collectWorkspacePackageJsonPaths, isYarnWorkspace } from '../proc/workspace_package_manifests.mjs';
import { HOST_MEMORY_EMERGENCY_KIB } from '../proc/admission_memory.mjs';
import { resolveDependencyRefreshLockPath } from '../proc/dependency_refresh.mjs';
import { nativeTestPreparationDeclaration, nativeTestRequiredToolsDeclaration, readNativeTestPreparationDemand } from '../fs/nativeTestInputs.mjs';
import { resolveWorkspaceTypeScriptCompilerArgs } from '../../../../../packages/cli-common/workspaceChildBuildEnv.mjs';
import { resolveCliPublicationBuildSteps } from '../../../../cli/scripts/buildPublication.mjs';
import { isCliTestBuildSkipped } from '../../../../cli/scripts/vitestPreparation.mjs';
import { readVitestSourcePreparation } from './vitest_config_preparation.mjs';
import { resolveCoreSlowSourceModeDefaults, shouldUseCliSourceEntrypoint } from '../../../../../packages/tests/src/testkit/process/providerSourcePreparation.mjs';
import { sourceWebExportDiagnosticEnv } from '../../build/sourceWebExportArgs.mjs';
import { parseEnvToObject } from '../env/dotenv.mjs';
import { buildRuntimeSnapshotObservationExpression } from './runtime_snapshot_observation.mjs';
import { LONG_LIVED_SSH_SERVER_ALIVE } from './ssh_liveness.mjs';
import { resolveRemoteServerRuntimeConfig, projectRemoteIrohEnvironment, projectDevTargetDiagnosticsEnvironment } from './server_environment.mjs';
export { resolveRemoteServerRuntimeConfig } from './server_environment.mjs';
import { resolveRemoteValidationPlacementClass } from './validation_preparation_policy.mjs';
import { readShellCommandLines, readShellCommandPrefix, workspaceBuildCommands, workspaceBuildSequence } from './shell_command_sequence.mjs';
import { HOST_ADMISSION_OBSERVATION, HOST_OBSERVATION_PROGRAMS } from './host_observation.mjs';
import { COMPILER_NATIVE_TEST_FILES, COMPILER_TEST_SUITES, refineCompilerSuiteSelection, sourceTestNativeScope } from './compiler_test_suites.mjs';
import { COMMIT_TYPE_COHERENCE_ADMISSION_CLASS, FOCUSED_TEST_ADMISSION_CLASSES, HEAVYWEIGHT_COMMAND_RESOURCES, LEGACY_VALIDATION_ADMISSION_CLASSES, SOURCE_RELOAD_ADMISSION_CLASS, SOURCE_WEB_EXPORT_ADMISSION_CLASS, SOURCE_WEB_EXPORT_MEMORY as EXPORT_MEMORY, SOURCE_WEB_EXPORT_MEMORY_SEGMENTS as EXPORT_MEMORY_SEGMENTS, VITEST_HEARTBEAT_RUNNER, isTypeScriptCompilationClass, resolveHeavyweightMemoryFloorKiB, resolvePlaywrightUiAdmissionClass, resolveColdAdmissionCpuCost, usesElasticAdmissionWorkers } from './command_resources.mjs';
export { HEAVYWEIGHT_COMMAND_RESOURCES, LEGACY_VALIDATION_ADMISSION_CLASSES, SOURCE_RELOAD_ADMISSION_CLASS } from './command_resources.mjs';

// Both dispatchers evaluate this policy. The native artifact is generated once,
// while argv and path normalization remain thin transport adapters.
// The native transport and controller coalescer consume this same projection.
// Only result-affecting inherited inputs participate; per-caller/session ids do
// not travel to the worker and must not split an otherwise identical command.
// The shared job runs with its leader's agent socket, scratch and runtime dirs,
// so SSH_AUTH_SOCK, TMPDIR and XDG_RUNTIME_DIR are not part of its identity;
// PATH participates through the tools it resolves (controller_coalescing.mjs).
const COMMAND_ENVIRONMENT = Object.freeze({
  preparation: ['HAPPIER_STACK_SKIP_REFRESH_DEPS', 'HAPPIER_STACK_DISABLE_REFRESH_DEPS', 'HAPPIER_CLI_TEST_SKIP_BUILD'],
  payload: ['HAPPIER_TYPESCRIPT_COMPILER', 'GOMAXPROCS', 'HAPPIER_TYPECHECK_LOCATIONS_ONLY', 'HAPPIER_TYPECHECK_SELECTION',
    'HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', 'HAPPY_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT',
    'HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD', 'HAPPY_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD'],
  vitest: ['HAPPIER_VITEST_MAX_WORKERS', 'VITEST_UI_MAX_FORKS', 'HAPPIER_VITEST_GOVERNOR_MAX_WORKERS',
    'VITEST_MAX_WORKERS', 'VITEST_MAX_THREADS', 'VITEST_MIN_THREADS', 'VITEST_MAX_FORKS', 'VITEST_MIN_FORKS'],
  controller: ['HOME', 'PATH', 'NODE_OPTIONS', 'CI',
    'HAPPIER_EXEC_CONFIG_PATH', 'HAPPIER_STACK_HOME_DIR', 'HAPPIER_STACK_STORAGE_DIR',
    'HAPPIER_STACK_SANDBOX_DIR', 'HAPPIER_STACK_PM_CACHE_BASE_DIR', 'HAPPIER_WORKSPACE_BUILD_MODE',
    'HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD', 'HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES',
    'HAPPIER_TYPECHECK_DISPATCHED', 'HSTACK_EXEC_PRE_DISPATCH_BUSY_TARGETS',
    'HSTACK_EXEC_PRE_DISPATCH_CAPACITY_TARGETS', 'HSTACK_EXEC_PRE_DISPATCH_DISK_TARGETS',
    'HSTACK_EXEC_PRE_DISPATCH_EXCLUDED_TARGETS', 'HSTACK_EXEC_PRE_DISPATCH_REFUSALS',
    'HSTACK_EXEC_PRE_DISPATCH_RETRY_COUNT', 'HSTACK_EXEC_PRE_DISPATCH_SYNC_FAILED'],
});

export const REMOTE_COMMAND_CLASSIFICATION = Object.freeze({
  packageManagerCommands: Object.freeze(['npm', 'npx', 'pnpm', 'yarn']),
  compilerNativeTestFiles: COMPILER_NATIVE_TEST_FILES,
  compilerTestSuites: COMPILER_TEST_SUITES,
  sourceTestScripts: Object.freeze(['vitest', 'vitest:local']),
  formatterCheckFlags: Object.freeze(['--check', '--list-different', '--help', '-h', '--version', '-V']),
  // These owners publish tracked files. Worker mirrors are one-way replicas;
  // place the whole writer (including preparation) on the source authority.
  trackedSourceWriteEntries: Object.freeze([
    'scripts/api-governance/cli.mjs',
    'packages/plugin-sdk/scripts/apiSurfaceCli.mjs',
    'packages/plugin-sdk/scripts/generatePublicToolchainCompatibility.mjs',
    'packages/sdk/scripts/generateActions.ts',
    'packages/embed/scripts/generateThemeTokenIds.mjs',
    'apps/ui/scripts/generateEmbedPlaceholderTheme.mjs',
  ]),
  trackedSourceDefaultWriteEntries: Object.freeze([
    'apps/docs/scripts/generateReference.mjs',
    'apps/website/scripts/optimize-images.mjs',
    'packages/plugin-sdk/scripts/buildHostedHtmlGuestBootstrap.mjs',
    'packages/plugin-sdk/scripts/generateActionTypeMap.mjs',
    'apps/server/scripts/schemaSync.ts',
  ]),
  // These CLIs do not implement --check: passing it still writes files.
  trackedSourceUnconditionalWriteEntries: Object.freeze([
    'scripts/generateSupportedAgentsStrip.mjs',
    'apps/ui/sources/theme.gen.ts',
    'apps/ui/tools/i18n/newLocale.ts',
    'apps/website/scripts/generate-plugin-manifest-schema.mjs',
    'apps/website/scripts/i18n-slice-overlays.mjs',
    'apps/website/scripts/optimize-feature-images.mjs',
    'packages/tests/fixtures/plugin-platform/out-of-tree-channel-socket-provider/scripts/write-manifest.mjs',
    'packages/tests/fixtures/plugin-platform/out-of-tree-triage-source/scripts/write-manifest.mjs',
  ]),
});
const DEFAULT_COMMAND_POLICY = Object.freeze({
  placement: 'worker-eligible', commandClass: 'unclassified', bootstrap: '0',
  validation: '0', kind: 'runtime', heavyClass: '', workerTool: '',
  workerArguments: '0', runnerKnown: '0', componentOverride: '',
  generator: '0', generatorCheck: '0', componentFromNative: '0',
  localCompile: '0', requiredTools: '', selfPublisher: '0', compilerLeaf: '0', controllerDispatcher: '0', workspaceLock: '',
  preparationBuildMode: 'strict', preparationScope: '',
  payloadDiskWrites: '0',
  workspaceSync: '1',
  compilerSuite: '0',
  testRunner: '0', browserRunner: '0', sourceUpdate: '0',
});
const validation = { validation: '1', bootstrap: '1', heavyClass: 'validation' };
// Available-memory envelopes, not process limits or fixed concurrency slots.
// The native selection and admission paths consume this generated policy too.
// 2026-10-05 Linux measurements: cli-common dist 1,853,332 KiB; Protocol
// dist 4,682,608 KiB. Both fit beneath the existing 6 GiB package-dist
// envelope.
// The successful full daemon worker request peaked at 16,442,992 KiB of
// aggregate process-tree RSS on Linux x64 (2026-10-05). The retained legacy
// package margin is unmeasured (6,291,456 - 4,682,608 = 1,608,848 KiB):
// peak + headroom = 18,051,840 KiB, rounded up to 18 GiB. This does not
// justify admitting a worker with only 15 GiB available.
// 2026-10-09 Round 2: two sequential public TS7 typecheck runs per app on
// Linux ARM64, sampling descendant RSS/VmHWM and /usr/bin/time -v. Largest
// observed metrics: UI 18,909,772, CLI 13,688,852, server 14,179,616 KiB.
// The legacy envelopes add that unmeasured margin and round up to whole GiB:
// UI 20, CLI 15, server 16. Round 3 owner decision applies these despite
// incomplete import graphs. General/root/mixed compilation retains the larger
// historical peak in command_resources.mjs; tsrs UI has its own calibration.
// Re-derive these envelopes if a clean graph measures higher. Admission
// diagnostics and compiler OOMs make insufficient headroom observable;
// these samples are observations, not certified maximum process limits.
// 2026-10-10 completed daemon source-bundle trees: nl1 (Linux x64)
// 8,660,328 KiB; mac-host (Darwin ARM64) 6,425,616 KiB, with dependency-first
// public author emission and the shared single-checker compiler owner.
// Protocol alone peaked at 6,533,716 KiB on nl1. The earlier parallel
// declaration pass was OOM-killed on linux2 at 12,356,912 KiB anonymous RSS.
// The larger recorded tree plus the legacy 1,608,848 KiB unmeasured margin
// is 10,269,176 KiB, rounded up to 10 GiB.
// Source-bundle's current successful calibration lives in command_resources.mjs.
// These historical runtime/compilation classes and package-dist are not Q1-complete:
// removing their legacy margin still needs successful class calibration.

const HEAVYWEIGHT_COMPILE_CLASSES = ['compilation', 'compilation-ui', 'compilation-ui-tsrs', 'compilation-cli', 'compilation-server', 'package-dist', 'runtime-build', 'native-custody'];
export { resolveHeavyweightMemoryFloorKiB, SOURCE_WEB_EXPORT_ADMISSION_CLASS };
export function largestHeavyweightClass(...classes) {
  return classes.filter(Boolean).reduce((largest, candidate) => !largest
    || resolveHeavyweightMemoryFloorKiB(candidate) > resolveHeavyweightMemoryFloorKiB(largest) ? candidate : largest, '');
}

const NODE_PRELOAD_OPTIONS = ['--import', '--require', '-r', '--loader', '--experimental-loader'];
const NODE_PACKAGE_EXECUTABLES = {
  'node_modules/expo/bin/cli': 'expo',
  'node_modules/@expo/cli/build/bin/cli': 'expo',
  'node_modules/playwright/cli.js': 'playwright',
  'node_modules/@playwright/test/cli.js': 'playwright',
  'node_modules/typescript/bin/tsc': 'tsc',
};

const COMMAND_RULES = [
  { when: { command: ['bun'], entry: ['build'], compile: ['1'] }, set: { requiredTools: 'bun' } },
  { when: { hasScript: ['1'] }, set: { bootstrap: '1' } },
  { when: { command: ['git'] }, set: { placement: 'primary-only', commandClass: 'vcs-authority' } },
  // Read-only searches run on the authoritative checkout: it is current by
  // definition, while a worker replica needs a full-tree flush per call
  // (nl3 2026-11-14: p50 14 s remote vs 0.76 s local).
  { when: { command: ['find', 'grep', 'rg'] }, set: { placement: 'primary-only', commandClass: 'source-search' } },
  { when: { command: ['rg'] }, set: { workerTool: 'rg' } },
  { when: { command: ['tsc', 'vitest'] }, set: validation },
  { when: { command: ['hstack-exec'] }, set: { validation: '1', heavyClass: 'validation' } },
  { when: { family: ['build', 'check', 'lint', 'test', 'tsc', 'typecheck', 'vitest'] }, set: validation },
  { when: { family: ['install'] }, set: { commandClass: 'dependency-install', heavyClass: 'dependency-install' } },
  { when: { family: ['test', 'vitest'] }, set: { workerTool: 'vitest' } },
  { when: { command: ['tsc'] }, set: { kind: 'typecheck', workerTool: 'typescript-native' } },
  { when: { command: ['tsrs'] }, set: { ...validation, kind: 'typecheck' } },
  { when: { packageExecutable: ['tsc'] }, set: { ...validation, kind: 'typecheck' } },
  { when: { executableVerb: ['playwright:test', 'playwright:open', 'playwright:codegen', 'playwright:show-trace'] }, set: { ...validation, testRunner: '1', browserRunner: '1' } },
  { when: { family: ['tsc', 'typecheck'] }, set: { kind: 'typecheck', workerTool: 'typescript-native' } },
  { when: { command: ['node', 'nodejs'], entry: ['runTypeScriptCli.mjs'] }, set: { ...validation, kind: 'typecheck', workerTool: 'typescript-native' } },
  // The coordinator still migrates databases and its test workers clone them.
  { when: { command: ['node', 'nodejs'], entryRepositoryPath: ['packages/tests/scripts/run-extended-db-docker.mjs'] },
    set: { ...validation, requiredTools: 'docker', payloadDiskWrites: '1' } },
  { when: { command: ['node', 'nodejs'], entry: ['buildTypeScriptPackageDist.mjs', 'build.mjs'] }, set: { ...validation, heavyClass: 'compilation' } },
  { when: { command: ['node', 'nodejs'], entryPath: ['packages/cli-common/scripts/build.mjs'] }, set: { componentOverride: 'packages/cli-common' } },
  // These finite owners acquire their declared dist leases jointly with native
  // capacity. Placement still consumes heavyClass; only an outer payload
  // reservation would invert their unreserved foreign-lease wait.
  { when: { command: ['node', 'nodejs'], entryRepositoryPath: [
    'scripts/workspaces/buildTypeScriptPackageDist.mjs',
    'packages/cli-common/scripts/build.mjs',
    'apps/cli/scripts/build.mjs',
  ] }, set: { selfPublisher: '1' } },
  // Resolve Git baselines on the controller before dispatching the validation work.
  { when: { command: ['node', 'nodejs'],
    entryRepositoryPath: ['scripts/workspaces/typecheckTouched.mjs', 'scripts/testing/dispatchAffectedTests.mjs'] },
    set: { controllerDispatcher: '1' } },
  // Source typecheck runners admit their compiler leaves directly. They do not
  // publish first-party dependency outputs or acquire publication custody.
  ...[{ command: ['node', 'nodejs'] }, { managerNode: ['1'] }].map(when => ({ when: { ...when, entryRepositoryPath: [
    'scripts/workspaces/runTypeScriptCli.mjs',
    'apps/server/scripts/runTypeScriptCli.mjs',
  ] }, set: { ...validation, kind: 'typecheck', workerTool: 'typescript-native', compilerLeaf: '1' } })),
  { when: { command: ['node', 'nodejs'], entryRepositoryPath: ['packages/plugin-sdk/scripts/bundleWorkspaceDeps.mjs'], declarations: ['1'], runScript: ['1'] }, set: { selfPublisher: '1' } },
  { when: { command: ['node', 'nodejs'], entryRepositoryPath: [
    'scripts/workspaces/ensureWorkspacePackagesBuiltCli.mjs',
    'apps/cli/scripts/buildSharedDeps.mjs',
    'apps/server/scripts/buildSharedDeps.mjs',
  ] }, set: { ...validation, selfPublisher: '1', heavyClass: 'compilation' } },
  { when: { command: ['node', 'nodejs'], entryRepositoryPath: ['apps/cli/scripts/buildPublication.mjs'] }, set: { selfPublisher: '1' } },
  { when: { command: ['vitest'] }, set: { runnerKnown: '1', workerTool: 'vitest', workerArguments: '1' } },
  { when: { command: ['node', 'nodejs', 'tsx'], entry: ['vitest.mjs'] }, set: { ...validation, runnerKnown: '1', workerTool: 'vitest', workerArguments: '1' } },
  { when: { command: ['node', 'nodejs'], entry: ['runVitestShards.mjs'], component: ['apps/cli'] }, set: { ...validation, runnerKnown: '1', workerTool: 'vitest' } },
  // A direct `node` run of the e2e heartbeat wrapper is the same workload as its package scripts.
  ...[{ command: ['node', 'nodejs'] }, { managerNode: ['1'] }].map(when => ({ when: { ...when, entry: ['run-vitest-with-heartbeat.mjs'] },
    set: { ...validation, runnerKnown: '1', workerTool: 'vitest', workerArguments: '1' } })),
  // Its UI Playwright sibling (2026-11-18): unclassified, the nested UI export prebuild queued 23+ min.
  ...[{ command: ['node', 'nodejs'] }, { managerNode: ['1'] }].map(when => ({ when: { ...when, entry: ['run-playwright-with-heartbeat.mjs'] },
    set: { ...validation } })),
  ...['apps/ui', 'apps/cli'].flatMap(componentOverride => [
    { when: { command: ['node', 'nodejs'], entryPath: [`${componentOverride}/scripts/runVitestShards.mjs`] }, set: { ...validation, runnerKnown: '1', workerTool: 'vitest', workerArguments: '1', componentOverride } },
    { when: { managerNode: ['1'], entryPath: [`${componentOverride}/scripts/runVitestShards.mjs`] }, set: { ...validation, runnerKnown: '1', workerTool: 'vitest', workerArguments: '1', componentOverride } },
  ]),
  { when: { script: REMOTE_COMMAND_CLASSIFICATION.sourceTestScripts }, set: { runnerKnown: '1' } },
  // Unknown native suites may consume emitted workspace packages. Only proven
  // source-resolving suites skip publication; all runners admit dependencies.
  { when: { command: ['node', 'nodejs'], nativeTest: ['1'] }, set: { ...validation, componentFromNative: '1' } },
  { when: { command: ['node', 'nodejs'], nativeTest: ['1'], nativeTestPath: [
    'packages/plugin-sdk/scripts/actionFamilyPublication.test.mjs',
    'packages/plugin-sdk/scripts/buildExampleProjects.test.mjs',
    'packages/plugin-sdk/scripts/buildHostedHtmlGuestBootstrap.test.mjs',
    'packages/plugin-sdk/scripts/capabilityMatrixMetadata.test.mjs',
    'packages/plugin-sdk/scripts/externalSessionUserProjectionContract.test.mjs',
    'packages/plugin-sdk/scripts/generateActionTypeMap.test.mjs',
    'packages/plugin-sdk/scripts/projectCatalogMetadata.test.mjs',
    'packages/plugin-sdk/scripts/publicDeclarationReport.test.mjs',
  ] }, set: { kind: 'source-test' } },
  { when: { command: ['node', 'nodejs'], nativeTest: ['1'], stackScope: ['1'] }, set: { kind: 'runtime', componentOverride: 'apps/stack' } },
  { when: { command: ['node', 'nodejs'], nativeTest: ['1'], nativeTestPath: ['apps/stack/scripts/dev_target_control.real.integration.test.mjs'] }, set: { requiredTools: 'mutagen' } },
  { when: { command: ['node', 'nodejs'], nativeTest: ['0'], workerRequest: ['1'], entryPath: ['apps/stack/scripts/build/remote_runtime_build.mjs'] }, set: { ...validation, kind: 'source-test', componentOverride: 'apps/stack' } },
  { when: { command: ['node', 'nodejs'], nativeTest: ['0'], workerRequest: ['1'], entryPath: ['scripts/build/remote_runtime_build.mjs'], component: ['apps/stack'] }, set: { ...validation, kind: 'source-test' } },
  // Both finite web entry points consume authored inputs and admit the same
  // measured tree; they do not require emitted Stack workspace prerequisites.
  { when: { command: ['node', 'nodejs'], nativeTest: ['0'], entryRepositoryPath: [
    'apps/stack/scripts/build/build_source_web_ui.mjs', 'apps/stack/scripts/build/build_web_artifact.mjs',
  ] }, set: { ...validation, kind: 'source-test', componentOverride: 'apps/stack', heavyClass: SOURCE_WEB_EXPORT_ADMISSION_CLASS } },
  // Serial entry graphs have their own measured envelope. SDK preparation
  // still retains the controller compilation guard. They prove modules load, so
  // like test consumers they need runtime outputs, not a strict type verdict.
  { when: { command: ['node', 'nodejs'], nativeTest: ['0'],
    entryRepositoryPath: ['apps/stack/scripts/perf/entry-load.mjs'] },
    set: { ...validation, componentOverride: 'apps/cli', preparationScope: 'entry-loads', localCompile: '1', heavyClass: 'entry-loads', preparationBuildMode: 'qa-runtime' } },
  // Reload coordinates completed lookup, finite production and activation.
  // Its producers jointly admit their own leases; charging the coordinator
  // first makes ordinary foreign-lease contention an admission-order refusal.
  // The worker's static imports consume emitted workspace packages before
  // those producers run, so prepare that closure through the runtime owner.
  { when: { command: ['node', 'nodejs'], nativeTest: ['0'], entryRepositoryPath: [
    'apps/stack/scripts/runtime/launch/prepareSourceRuntimeReload.mjs',
    'apps/stack/scripts/utils/dev_targets/source_runtime_producer.mjs',
  ] },
    set: { ...validation, kind: 'runtime', componentOverride: 'apps/stack', heavyClass: 'source-bundle', selfPublisher: '1' } },
  { when: { command: ['node', 'nodejs'], nativeTest: ['0'],
    entryRepositoryPath: ['apps/stack/scripts/runtime/launch/prepareSourceRuntimeReload.mjs'] },
    set: { heavyClass: SOURCE_RELOAD_ADMISSION_CLASS } },
  // Explicit source workers preload the canonical resolver before linking
  // their static graph. They must not prepare/read a shared emitted closure.
  { when: { command: ['node', 'nodejs'], nativeTest: ['0'], sourceCondition: ['1'],
    entryRepositoryPath: ['apps/stack/scripts/runtime/launch/prepareSourceRuntimeReload.mjs',
      'apps/stack/scripts/utils/dev_targets/source_runtime_producer.mjs'] },
    set: { kind: 'source-test' } },
  // Content checking prepares Protocol's reference renderer through the
  // finite workspace publisher. Fit that producer's existing envelope for
  // placement, but leave its capacity/lease admission to the publisher.
  { when: { command: ['node', 'nodejs'], nativeTest: ['0'], entryRepositoryPath: ['apps/docs/scripts/checkContent.mjs'] },
    set: { ...validation, componentOverride: 'apps/docs', heavyClass: 'runtime-build', selfPublisher: '1' } },
  // Suite coordination publishes dependencies first, then the managed native
  // runner acquires its finite test envelope. Never reserve that envelope
  // across the coordinator's foreign-publication wait.
  // The suite executes real server and daemon Bun builds on its selected host.
  { when: { command: ['node', 'nodejs'], nativeTest: ['0'], entryRepositoryPath: ['apps/stack/scripts/test_ci.mjs', 'apps/stack/scripts/test_integration.mjs'] },
    set: { ...validation, componentOverride: 'apps/stack', heavyClass: 'source-bundle', selfPublisher: '1', requiredTools: 'bun' } },
  { when: { command: ['node'], stripTypes: ['1'], entryPath: ['apps/cli/scripts/build-owned/generateBundledPluginEntries.ts', 'scripts/build-owned/generateBundledPluginEntries.ts'] }, set: { generator: '1', workerTool: 'bundled-plugin-generator', heavyClass: 'validation', placement: 'primary-only' } },
  { when: { command: ['node'], stripTypes: ['1'], entryPath: ['apps/cli/scripts/build-owned/generateBundledPluginEntries.ts', 'scripts/build-owned/generateBundledPluginEntries.ts'], mode: ['check'] }, set: { ...validation, placement: 'worker-eligible', generatorCheck: '1', componentOverride: 'apps/cli' } },
  { when: { command: ['node'], stripTypes: ['1'], sourceCondition: ['1'], entryPath: ['apps/cli/scripts/build-owned/generateBundledPluginEntries.ts', 'scripts/build-owned/generateBundledPluginEntries.ts'], mode: ['check'] }, set: { kind: 'source-test' } },
  { when: { script: ['check:first-party-plugins:finite', 'check:first-party-plugins:finite:local', 'plugins:aggregate:finite', 'test:migration:bundled-plugin-projections', 'test:migration:governance'] }, set: { ...validation, generatorCheck: '1', componentOverride: 'apps/cli' } },
];
const FINAL_COMMAND_RULES = [
  { when: { command: ['oxfmt'], formatterCheck: ['0'] },
    set: { placement: 'primary-only', commandClass: 'tracked-source-writer', generator: '1' } },
  { when: { command: ['go'], entryRepositoryPath: ['packages/plugins/cliproxyapi/managed-runtime/tools/catalog'] },
    set: { placement: 'primary-only', commandClass: 'tracked-source-writer', generator: '1' } },
  { when: { command: ['node', 'nodejs', 'tsx'], entryRepositoryPath: REMOTE_COMMAND_CLASSIFICATION.trackedSourceWriteEntries, write: ['1'], readOnly: ['0'] },
    set: { placement: 'primary-only', commandClass: 'tracked-source-writer', generator: '1' } },
  { when: { command: ['node', 'nodejs', 'tsx'], entryRepositoryPath: REMOTE_COMMAND_CLASSIFICATION.trackedSourceDefaultWriteEntries, readOnly: ['0'] },
    set: { placement: 'primary-only', commandClass: 'tracked-source-writer', generator: '1' } },
  { when: { command: ['node', 'nodejs', 'tsx'], entryRepositoryPath: REMOTE_COMMAND_CLASSIFICATION.trackedSourceUnconditionalWriteEntries },
    set: { placement: 'primary-only', commandClass: 'tracked-source-writer', generator: '1' } },
  { when: { command: ['node', 'nodejs'], entryRepositoryPath: ['apps/cli/scripts/build-owned/generateBundledPluginEntries.ts'], mode: ['write'] },
    set: { placement: 'primary-only', commandClass: 'tracked-source-writer', generator: '1' } },
  { when: { command: ['node', 'nodejs'], entryRepositoryPath: ['apps/website/scripts/i18n-extract.mjs'], readOnly: ['0'], report: ['0'] },
    set: { placement: 'primary-only', commandClass: 'tracked-source-writer', generator: '1' } },
  { when: { command: ['node', 'nodejs'], entryRepositoryPath: ['apps/stack/scripts/utils/dev_targets/native_execution_projection.mjs'], write: ['1'] },
    set: { placement: 'primary-only', commandClass: 'tracked-source-writer', generator: '1' } },
  { when: { command: ['node', 'nodejs'], entryPath: ['scripts/runVitestShards.mjs'], component: ['apps/ui', 'apps/cli'] }, set: { ...validation, runnerKnown: '1', workerTool: 'vitest', workerArguments: '1' } },
  { when: { managerNode: ['1'], entryPath: ['scripts/runVitestShards.mjs'], component: ['apps/ui', 'apps/cli'] }, set: { ...validation, runnerKnown: '1', workerTool: 'vitest', workerArguments: '1' } },
  // These public package scripts expand to the authored source shard runners.
  { when: { component: ['apps/ui'], script: ['test:unit', 'test:unit:local'] }, set: { runnerKnown: '1' } },
  { when: { component: ['apps/cli'], script: ['test:unit:vitest', 'test:unit:vitest:local'] }, set: { runnerKnown: '1' } },
  { when: { admissionWrapper: ['1'] }, set: { validation: '1' } },
  // Test consumers need runtime outputs; their own compiler lanes retain
  // responsibility for strict checking. Artifact/build consumers stay strict.
  { when: { nativeTest: ['1'] }, set: { preparationBuildMode: 'qa-runtime' } },
  { when: { runnerKnown: ['1'] }, set: { preparationBuildMode: 'qa-runtime' } },
  { when: { family: ['test', 'vitest'] }, set: { preparationBuildMode: 'qa-runtime' } },
  // Artifact-consuming CLI setup retains its existing publication custody.
  // Native tools come from the selected package declaration below.
  // Source-only readers release that resource after preparation below.
  { when: { component: ['apps/cli'], workerTool: ['vitest'], generatorCheck: ['0'] }, set: {
    workspaceLock: '.project/tmp/cli-dist-build.lock',
  } },
  { when: { script: ['types:check'], component: ['apps/docs'] }, set: { ...validation, kind: 'typecheck', workerTool: 'typescript-native' } },
  { when: { bootstrap: ['1'], heavyClass: [''] }, set: { heavyClass: 'dependency-install' } },
  { when: { entry: ['remote_runtime_build.mjs'] }, set: { heavyClass: 'compilation' } },
  { when: { validation: ['1'] }, set: { commandClass: 'targeted-validation' } },
  { when: { validation: ['1'], component: ['.'] }, set: { commandClass: 'full-validation' } },
  { when: { family: ['build'] }, set: { heavyClass: 'compilation' } },
  { when: { kind: ['typecheck'] }, set: { heavyClass: 'compilation' } },
  ...['ui', 'cli', 'server'].map(component => ({
    when: { kind: ['typecheck'], component: [`apps/${component}`] }, set: { heavyClass: `compilation-${component}` },
  })),
  // 2026-10-09 public checks: Protocol tree VmHWM 10,420,624 KiB;
  // cli-common 2,777,992 KiB; Plugin SDK 4,428,896 KiB; docs 439,544 KiB
  // with fresh incremental-state files. The SDK reached
  // both compiler programs and reported only fixture TS2322 diagnostics.
  // With the existing 1,608,848 KiB measured
  // headroom these fit the existing 18 and 6 GiB classes respectively.
  { when: { kind: ['typecheck'], component: ['packages/protocol'] }, set: { heavyClass: 'runtime-build' } },
  { when: { kind: ['typecheck'], component: ['packages/cli-common', 'packages/plugin-sdk', 'apps/docs'] }, set: { heavyClass: 'package-dist' } },
  // Successful complete default-project checks on 2026-11-08 fit 6 GiB;
  // largest sampled tree RSS 4,877,652 KiB (Agents). Keep other projects
  // and unmeasured package checks on their independent existing envelopes.
  // Evidence: admission-floor-classes-1108/c2-typecheck-*.json.
  { when: { kind: ['typecheck'], component: ['packages/agents', 'packages/brand', 'packages/connection-supervisor', 'packages/peer-mediation', 'packages/peer-transport', 'packages/support'], project: ['tsconfig.json', './tsconfig.json'], singleProject: ['1'] }, set: { heavyClass: 'package-dist' } },
  { when: { kind: ['typecheck'], mixedProjects: ['1'] }, set: { heavyClass: 'compilation' } },
  { when: { command: ['tsrs'], heavyClass: ['compilation-ui'] }, set: { heavyClass: 'compilation-ui-tsrs' } },
  { when: { executableVerb: ['expo:export'] }, set: { commandClass: 'expo-export', heavyClass: SOURCE_WEB_EXPORT_ADMISSION_CLASS, bootstrap: '1' } },
  { when: { executableVerb: ['expo:start'] }, set: { commandClass: 'expo-dev' } },
  // An explicit noEmit root checks its imported graph, not the whole workspace.
  // Reuse the Protocol graph envelope (10,420,624 KiB measured above), rather
  // than the focused-test envelope: a single root can import a large graph.
  { when: { kind: ['typecheck'], singleRootNoEmit: ['1'] }, set: { heavyClass: 'runtime-build' } },
  { when: { command: ['node', 'nodejs'], nativeTest: ['0'], workerRequest: ['1'], entryPath: ['apps/stack/scripts/build/remote_runtime_build.mjs'] }, set: { heavyClass: 'runtime-build' } },
  { when: { command: ['node', 'nodejs'], nativeTest: ['0'], workerRequest: ['1'], entryPath: ['scripts/build/remote_runtime_build.mjs'], component: ['apps/stack'] }, set: { heavyClass: 'runtime-build' } },
  { when: { script: ['build', 'build:finite', 'build:clean'], component: ['packages/cli-common', 'packages/protocol'] }, set: { heavyClass: 'package-dist' } },
  // Privacy-kit's pkgroll build measured 496,368 KiB tree RSS on 2026-11-08;
  // admission-floor-classes-1108/privacy-kit-measurement.json. Like cli-common,
  // this finite package build fits the existing 6 GiB dist envelope.
  { when: { command: ['node', 'nodejs'], entryRepositoryPath: ['packages/cli-common/scripts/build.mjs', 'packages/privacy-kit/scripts/build.mjs'] }, set: { heavyClass: 'package-dist' } },
  // Strict dependency dist builds compile one package, not the public check
  // graph. Successful isolated 2026-11-08 tree RSS peaks: Protocol 4,732,356
  // KiB and SDK 4,358,944 KiB; admission-floor-classes-1108/c2-isolated-*
  // measurements. Both fit package-dist. Public checks retain their separate
  // calibration; cross-package and root/unknown builds remain general.
  { when: { command: ['node', 'nodejs'], entry: ['buildTypeScriptPackageDist.mjs'], packageComponent: ['1'], project: ['tsconfig.json', './tsconfig.json'], singleProject: ['1'] }, set: { heavyClass: 'package-dist' } },
  { when: { command: ['node', 'nodejs'], entry: ['buildTypeScriptPackageDist.mjs'], noCheck: ['1'] }, set: { heavyClass: 'package-dist' } },
  // Carry the explicit envelope into placement before its payload starts.
  { when: { admissionWrapper: ['1'] }, set: { heavyClass: 'compilation' } },
  ...Object.keys(HEAVYWEIGHT_COMMAND_RESOURCES).map(heavyClass => ({
    when: { admissionWrapper: ['1'], admissionClass: [heavyClass] }, set: { heavyClass },
  })),
  { when: { admissionWrapper: ['1'], admissionClass: LEGACY_VALIDATION_ADMISSION_CLASSES }, set: { heavyClass: 'validation' } },
  // CLI unit aliases use the same source resolver as direct Vitest. Runtime
  // preparation would build the emitted closure and escalate their parent
  // validation reservation for the rest of the test run.
  { when: { kind: ['runtime'], component: ['apps/cli'], script: ['test', 'test:local', 'test:unit', 'test:unit:local', 'test:unit:vitest', 'test:unit:vitest:local'], config: ['vitest.config.ts'], resolverOverride: ['0'] }, set: { runnerKnown: '1' } },
  // Native source prerequisites are staged under their own admitted producer
  // lease before the payload. Retaining it through tests prevents a nested
  // compiler from waiting for its legitimate larger resource envelope.
  { when: { kind: ['source-test'], component: ['apps/cli'], workerTool: ['vitest'] }, set: { workspaceLock: '' } },
  // These suites execute the canonical compiler or its API in test bodies.
  // Reserve the composed workload before starting the parent: placement-only
  // demand cannot cover nested admission. Refine focused file selections
  // against this same inventory and preserve explicit enclosing reservations.
  ...REMOTE_COMMAND_CLASSIFICATION.compilerTestSuites.map(suite => ({
    when: { workerTool: ['vitest'], generatorCheck: ['0'], admissionWrapper: ['0'], resolverOverride: ['0'], heavyClass: ['validation'], component: [suite.component], config: suite.configs },
    set: { heavyClass: 'compilation', compilerSuite: '1' },
  })),
  { when: { nativeTest: ['1'], admissionWrapper: ['0'], heavyClass: ['validation'], nativeCompilerSuite: ['1'] }, set: { heavyClass: 'compilation' } },
  { when: { component: ['.'], script: ['test:tooling:self'], admissionWrapper: ['0'], heavyClass: ['validation'] }, set: { heavyClass: 'compilation' } },
  { when: { heavyClass: HEAVYWEIGHT_COMPILE_CLASSES }, set: { localCompile: '1' } },
  // Private-index trees belong to this source checkout. Admit its complete
  // compiler workload locally without the general controller compile refusal.
  { when: { command: ['node', 'nodejs'], nativeTest: ['0'], entryRepositoryPath: ['scripts/workspaces/checkCommitTypeCoherence.mjs'] },
    set: { ...validation, kind: 'typecheck', placement: 'primary-only',
      commandClass: 'full-validation', heavyClass: COMMIT_TYPE_COHERENCE_ADMISSION_CLASS, localCompile: '0', selfPublisher: '1' } },
  { when: { placement: ['primary-only'], generator: ['1'] }, set: { commandClass: 'tracked-source-writer' } },
  // Input writers must repair inconsistent lockfiles before frozen preparation
  // can succeed. Keep their writes on the source authority and serialize them
  // with refresh through the existing dependency writer resource.
  { when: { dependencyInputWriter: ['1'] }, set: {
    placement: 'primary-only', commandClass: 'dependency-input-writer', bootstrap: '0',
    heavyClass: 'dependency-install', generator: '1',
  } },
  // Exact host observations read only kernel/admission state. They neither
  // prepare checkout dependencies nor wait for capacity or source freshness.
  { when: { hostObservation: ['1'], admissionWrapper: ['0'] }, set: {
    commandClass: 'host-observation', bootstrap: '0', validation: '0', heavyClass: '', workspaceSync: '0',
  } },
  // Only the controller expands configured targets. Its finite worker request
  // retains the ordinary host-local publisher policy and resource admission.
  { when: { command: ['node', 'nodejs'], nativeTest: ['0'], workerRequest: ['0'],
    entryRepositoryPath: ['scripts/workspaces/ensureWorkspacePackagesBuiltCli.mjs'] },
    set: { placement: 'primary-only', commandClass: 'workspace-build-coordinator',
      heavyClass: '', localCompile: '0', bootstrap: '0', validation: '0' } },
  // Test-runner payloads. The controller refuses them under explicit --local
  // and local fallback: agents' suites run routed (owner 2026-11-18).
  { when: { workerTool: ['vitest'] }, set: { testRunner: '1' } },
  { when: { command: ['node', 'nodejs'], nativeTest: ['1'] }, set: { testRunner: '1' } },
  { when: { command: ['node', 'nodejs'], entry: ['run-playwright-with-heartbeat.mjs'] }, set: { testRunner: '1', browserRunner: '1' } },
  { when: { managerNode: ['1'], entry: ['run-playwright-with-heartbeat.mjs'] }, set: { testRunner: '1', browserRunner: '1' } },
  { when: { command: ['agent-browser', 'chrome', 'chromium', 'chromium-browser', 'google-chrome', 'firefox'] },
    set: { testRunner: '1', browserRunner: '1' } },
  { when: { command: ['jest'] }, set: { testRunner: '1' } },
];
function commandBasename(value) {
  return String(value ?? '').trim().replaceAll('\\', '/').split('/').at(-1);
}
function normalizeCommandPath(value) {
  return posix.normalize(String(value ?? '.').replaceAll('\\', '/')).replace(/\/+$/u, '') || '.';
}
function compilerProjectDirectory(project) {
  const normalized = normalizeCommandPath(project);
  const directory = normalized.endsWith('.json') ? posix.dirname(normalized) : normalized;
  // Finite compiler projections inherit the authored package's resource owner.
  return directory.replace(/(?:^|\/)node_modules\/\.cache\/tsc$/u, '') || '.';
}
const COMMAND_REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/u, '');

function nativeTestComponent(testPath, repoRoot = COMMAND_REPO_ROOT) {
  let parent = posix.dirname(testPath);
  if (parent.startsWith('/') || parent === '..' || parent.startsWith('../')) return '';
  while (parent !== '.') {
    if (existsSync(repoRoot + '/' + parent + '/package.json')) return parent;
    parent = posix.dirname(parent);
  }
  return '';
}
function applyCommandRules(facts, rules, policy) {
  for (const rule of rules) {
    if (Object.entries(rule.when).every(([key, values]) => values.includes(String(facts[key] ?? policy[key] ?? '')))) Object.assign(policy, rule.set);
  }
  return policy;
}
// Placement carries the admitted identity alongside the explicit tools. Its values are opaque, not payload argv.
const ADMISSION_METADATA_PREFIXES = ['--admission-root=', '--machine=', '--failure-id=', '--workspace-locks=',
  '--identity-cwd=', '--projects=', '--identity-arg='];
const ADMISSION_FLAGS = ['--no-wait', '--exec-admitted', '--require-inherited'];
function normalizeCommandArguments(commandArgs, cwd, repoRoot = COMMAND_REPO_ROOT) {
  let args = Array.isArray(commandArgs) ? commandArgs.map(String) : [];
  if (args[0] === '--') args = args.slice(1);
  if (args[0]?.startsWith('--script=')) args = ['pnpm', 'run', '--silent', args[0].slice(9), ...args.slice(1)];
  const command = commandBasename(args[0]);
  if (command === 'env') {
    let index = 1;
    while (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(args[index] ?? '')) index++;
    if (args[index] && !args[index].startsWith('-')) {
      const payload = normalizeCommandArguments(args.slice(index), cwd, repoRoot);
      return { ...payload, commandEnvironment: { ...Object.fromEntries(args.slice(1, index).map(assignment => {
        const separator = assignment.indexOf('=');
        return [assignment.slice(0, separator), assignment.slice(separator + 1)];
      })), ...payload.commandEnvironment } };
    }
  }
  if (command === 'hstack-exec') {
    const admission = args[1] === '--heavyweight-admission';
    let admissionClass = admission ? 'validation' : null;
    let declaredTools = [];
    let payloadCwd = cwd;
    for (let index = admission ? 2 : 1; index < args.length; index += 1) {
      const argument = args[index];
      if (argument === '--' || (!admission && argument.startsWith('--script='))) {
        const payloadArgs = args.slice(argument === '--' ? index + 1 : index);
        if (payloadArgs.length) {
          const payload = normalizeCommandArguments(payloadArgs, payloadCwd, repoRoot);
          // Admission owns resources, not the payload's preparation contract.
          // Resource wrappers cannot relocate a primary-only payload, even
          // when that payload needs no dependency preparation.
          return { ...payload,
            ...(admission ? { admissionWrapper: '1', admissionClass } : {}),
            declaredRequiredTools: [...new Set([...(payload.declaredRequiredTools ?? []), ...declaredTools])],
            executorContext: { args: payloadArgs, cwd: payloadCwd, admissionClass },
          };
        }
        break;
      }
      if (admission && argument.startsWith('--class=')) admissionClass = argument.slice(8);
      else if (admission && argument.startsWith('--required-tools=')) {
        declaredTools = parseRequiredToolsDeclaration(argument.slice('--required-tools='.length));
      } else if (!admission && (argument === '--cwd' || argument.startsWith('--cwd='))) {
        const directory = argument === '--cwd' ? args[++index] : argument.slice('--cwd='.length);
        if (!directory) break;
        const pathApi = /^[a-z]:[\\/]/iu.test(repoRoot) ? win32 : posix;
        payloadCwd = pathApi.resolve(repoRoot, directory.replaceAll('\\', '/'));
      } else if (!admission || !(ADMISSION_FLAGS.includes(argument) || ADMISSION_METADATA_PREFIXES.some(prefix => argument.startsWith(prefix)))) break;
    }
  }
  const managerIndex = command === 'corepack' ? 1 : 0;
  const manager = commandBasename(args[managerIndex]).replace(/^pnpm\.(?:cmd|exe)$/iu, 'pnpm');
  let script = '', scriptArguments = [], entry = commandBasename(args[1]), managerCwd = '', managerNode = '0', workspace = '', managerEntryIndex = 1;
  let managerRun = false;
  if (REMOTE_COMMAND_CLASSIFICATION.packageManagerCommands.includes(manager)) {
    for (let index = managerIndex + 1; index < args.length; index += 1) {
      const arg = args[index];
      if (arg === '--cwd' || arg === '--dir' || arg === '-C') { managerCwd = args[++index] ?? '.'; continue; }
      if (arg.startsWith('--cwd=')) { managerCwd = arg.slice(6); continue; }
      if (arg.startsWith('--dir=')) { managerCwd = arg.slice(6); continue; }
      if (arg === 'workspace' && manager === 'yarn') { workspace = args[++index] ?? ''; continue; }
      if (manager === 'pnpm' && (arg === '--filter' || arg === '-F')) { workspace = args[++index] ?? ''; continue; }
      if (manager === 'pnpm' && arg.startsWith('--filter=')) { workspace = arg.slice(9); continue; }
      if (arg.startsWith('-')) continue;
      if (manager === 'npx' || (!managerRun && ['exec', 'dlx', 'x'].includes(arg))) {
        // Binary launchers do not consult same-named package scripts. Reuse
        // the payload policy, including its runner and preparation decisions.
        const directory = managerCwd.replaceAll('\\', '/');
        const payloadCwd = directory.startsWith('/') ? directory : posix.join(String(cwd).replaceAll('\\', '/'), directory);
        const payloadArgs = args.slice(manager === 'npx' ? index : index + 1);
        return { ...normalizeCommandArguments(payloadArgs, payloadCwd, repoRoot),
          binaryContext: { args: payloadArgs, cwd: payloadCwd, workspace } };
      }
      if (arg === 'run') { managerRun = true; continue; }
      script = arg;
      scriptArguments = args.slice(index + 1).filter((value, offset) => offset !== 0 || value !== '--');
      if (arg === 'node') { managerNode = '1'; managerEntryIndex = index + 1; entry = commandBasename(args[managerEntryIndex]); }
      break;
    }
  }
  let stripTypes = args[1] === '--experimental-strip-types' ? '1' : '0';
  let sourceCondition = '0';
  let entryIndex = managerNode === '1' ? managerEntryIndex : stripTypes === '1' ? 2 : 1;
  const nodeCommand = command === 'node' || command === 'nodejs' || managerNode === '1';
  if (nodeCommand) {
    stripTypes = '0';
    entryIndex = managerNode === '1' ? managerEntryIndex : 1;
    // These are Node prefixes, not payload options. Stop at the entry (also
    // -e/-p), so source text never becomes an executable script identity.
    while (entryIndex < args.length) {
      const argument = args[entryIndex];
      if (argument === '--experimental-strip-types') { stripTypes = '1'; entryIndex += 1; }
      else if (NODE_PRELOAD_OPTIONS.includes(argument)) entryIndex += 2;
      else if (NODE_PRELOAD_OPTIONS.some(option => argument.startsWith(`${option}=`)) || /^-r[^=]/u.test(argument)) entryIndex += 1;
      else if (/^--(?:max-old-space-size|max_old_space_size)=/u.test(argument)) entryIndex += 1;
      else if (argument === '--max-old-space-size' || argument === '--max_old_space_size') entryIndex += 2;
      else if (argument === '--conditions' || argument === '-C') {
        if (args[entryIndex + 1] === 'happier-source') sourceCondition = '1';
        entryIndex += 2;
      }
      else if (argument.startsWith('--conditions=')) {
        if (argument === '--conditions=happier-source') sourceCondition = '1';
        entryIndex += 1;
      }
      else break;
    }
    entry = commandBasename(args[entryIndex]);
  } else if (stripTypes === '1') entry = commandBasename(args[2]);
  let rawEntryPath = String(args[entryIndex] ?? '').replaceAll('\\', '/');
  if (command === 'go' && args.includes('run')) {
    const directoryIndex = args.indexOf('-C');
    const pathApi = /^[a-z]:[\\/]/iu.test(repoRoot) ? win32 : posix;
    rawEntryPath = pathApi.resolve(repoRoot, String(cwd), directoryIndex < 0 ? '.' : args[directoryIndex + 1], args[args.indexOf('run') + 1] ?? '.').replaceAll('\\', '/');
    entry = commandBasename(rawEntryPath);
  }
  // The server's canonical TS runner forwards tsx argv unchanged.
  if (entry === 'runTsx.mjs' && /(?:^|\/)scripts\/runTsx\.mjs$/u.test(rawEntryPath)) {
    const payload = args.slice(entryIndex + 1).find(arg => /\.(?:ts|tsx)$/u.test(arg));
    if (payload) { rawEntryPath = payload.replaceAll('\\', '/'); entry = commandBasename(payload); }
  }
  const normalizedRepoRoot = normalizeCommandPath(repoRoot);
  const entryPath = posix.normalize(rawEntryPath.startsWith(normalizedRepoRoot + '/') ? rawEntryPath.slice(normalizedRepoRoot.length + 1) : rawEntryPath);
  const packageExecutable = nodeCommand ? Object.entries(NODE_PACKAGE_EXECUTABLES).find(([path]) => entryPath === path || entryPath.endsWith(`/${path}`))?.[1] ?? '' : '';
  const rawCompilerArguments = /^(?:tsc|tsgo|tsrs)(?:\.(?:cmd|exe))?$/iu.test(command) ? args.slice(1)
    : nodeCommand && /(?:^|\/)node_modules\/typescript\/(?:bin\/tsc|lib\/_?tsc\.js)$/u.test(entryPath)
      ? args.slice(entryIndex + 1) : null;
  const executableVerb = `${packageExecutable || command}:${nodeCommand ? args[entryIndex + 1] ?? '' : entry}`;
  let config = 'vitest.config.ts', resolverOverride = '0', project = '', mode = 'write', noCheck = '0';
  const projects = [];
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index];
    if (/^(?:--root|--workspace|--project)(?:=|$)/u.test(arg) || arg.startsWith('-r')) resolverOverride = '1';
    if (arg === '--noCheck') {
      noCheck = '1';
      if (args[index + 1] === 'true' || args[index + 1] === 'false') noCheck = args[++index] === 'true' ? '1' : '0';
    }
    else if (arg === '--noCheck=true' || arg === '--noCheck=false') noCheck = arg === '--noCheck=true' ? '1' : '0';
    else if (arg === '--config' || arg === '-c') config = args[++index] ?? '';
    else if (arg.startsWith('--config=')) config = arg.slice(9);
    else if (arg.startsWith('-c') && arg.length > 2) config = arg.slice(2);
    else if (arg === '--project' || arg === '-p') { project = args[++index] ?? ''; projects.push(project); }
    else if (arg.startsWith('--project=')) { project = arg.slice(10); projects.push(project); }
    else if (arg.startsWith('-p') && arg.length > 2) { project = arg.slice(2); projects.push(project); }
    else if (arg === '--mode') mode = args[++index] ?? '';
    else if (arg.startsWith('--mode=')) mode = arg.slice(7);
  }
  const slashCwd = String(cwd ?? '.').replaceAll('\\', '/');
  const scopedEntry = normalizeCommandPath(/^(?:\/|[a-z]:\/)/iu.test(rawEntryPath)
    ? rawEntryPath : posix.join(slashCwd, rawEntryPath));
  const entryRepositoryPath = scopedEntry.startsWith(normalizedRepoRoot + '/')
    ? scopedEntry.slice(normalizedRepoRoot.length + 1) : scopedEntry;
  const projectScopes = new Set(projects.map(value => {
    const directory = compilerProjectDirectory(value);
    const scope = normalizeCommandPath(directory.startsWith('/') ? directory : posix.join(slashCwd, directory));
    return scope.startsWith(COMMAND_REPO_ROOT + '/') ? scope.slice(COMMAND_REPO_ROOT.length + 1) : scope;
  }));
  const nativeCwd = slashCwd === normalizedRepoRoot ? '.'
    : slashCwd.startsWith(normalizedRepoRoot + '/') ? slashCwd.slice(normalizedRepoRoot.length + 1) : slashCwd;
  const testArgumentStart = command === 'node' || command === 'nodejs' ? entryIndex : 1;
  const testPaths = args.slice(testArgumentStart).filter(arg => !arg.startsWith('-') && /\.(?:[cm]?[jt]s)$/u.test(arg)).map(arg => {
    const path = arg.replaceAll('\\', '/');
    return posix.normalize(path.startsWith(normalizedRepoRoot + '/') ? path.slice(normalizedRepoRoot.length + 1)
      : path.startsWith('/') ? path : posix.join(nativeCwd, path));
  });
  const testComponents = testPaths.map(path => nativeTestComponent(path, normalizedRepoRoot));
  const vitestArguments = command === 'vitest' ? args.slice(1)
    : ['vitest.mjs', 'run-vitest-with-heartbeat.mjs', 'runVitestShards.mjs'].includes(entry) ? args.slice(entryIndex + 1)
      : scriptArguments;
  let admissionClass = '';
  if (command === 'hstack-exec' && args[1] === '--heavyweight-admission') {
    admissionClass = 'validation';
    for (const argument of args.slice(2)) {
      if (argument === '--') break;
      if (argument.startsWith('--class=')) admissionClass = argument.slice('--class='.length);
    }
  }
  let lockfileOnly = '0';
  for (const argument of args.slice(managerIndex + 1)) {
    if (argument === '--') break;
    if (argument === '--lockfile-only' || argument === '--lockfile-only=true') lockfileOnly = '1';
    else if (argument === '--no-lockfile-only' || argument === '--lockfile-only=false') lockfileOnly = '0';
  }
  return {
    command, packageExecutable, executableVerb, manager, script, scriptArguments, vitestArguments, family: script.split(':', 1)[0], entry, entryPath, entryRepositoryPath, entryArguments: args.slice(entryIndex + 1), managerNode, admissionClass, workspace,
    dependencyInputWriter: manager === 'pnpm' && !managerRun && ['install', 'i'].includes(script) ? lockfileOnly : '0',
    write: args.some(arg => arg === '--write' || arg === '--write-command-policy' || arg === '--write-sync-policy') ? '1' : '0',
    readOnly: args.includes('--check') ? '1' : '0',
    report: args.includes('--report') ? '1' : '0',
    formatterCheck: args.some(arg => REMOTE_COMMAND_CLASSIFICATION.formatterCheckFlags.includes(arg)) ? '1' : '0',
    admissionWrapper: command === 'hstack-exec' && args[1] === '--heavyweight-admission' ? '1' : '0',
    hostObservation: (command === 'hstack-exec' && args.length === 2 && args[1] === '--heavyweight-memory-sample')
      || (['node', 'nodejs'].includes(command) && args.length === 3
        && entryRepositoryPath === HOST_ADMISSION_OBSERVATION.entry && HOST_ADMISSION_OBSERVATION.flags.includes(args[2]))
      || (['node', 'nodejs'].includes(command) && args.length === 3 && args[1] === '-e'
        && Object.values(HOST_OBSERVATION_PROGRAMS).includes(args[2])) ? '1' : '0',
    noCheck,
    compile: args.slice(1, args.indexOf('--') < 0 ? args.length : args.indexOf('--')).includes('--compile') ? '1' : '0',
    declarations: args.includes('--declarations') ? '1' : '0',
    runScript: args.some(arg => arg.startsWith('--run-script=') && arg.length > '--run-script='.length) ? '1' : '0',
    hasScript: script ? '1' : '0', nativeTest: args.includes('--test') ? '1' : '0',
    stripTypes, sourceCondition, mode, config: normalizeCommandPath(config), resolverOverride,
    nativeLoader: args.some(arg => /^(?:--import|--require|--loader|--experimental-loader)(?:=|$)/.test(arg) || /^-r/.test(arg)) ? '1' : '0',
    workerRequest: args.some(arg => arg.startsWith('--worker-request=') && arg.length > '--worker-request='.length) ? '1' : '0',
    component: normalizeCommandPath(slashCwd), managerCwd, project, singleProject: projects.length === 1 ? '1' : '0', mixedProjects: projectScopes.size > 1 ? '1' : '0',
    rawCompilerArguments, nativeTestPaths: testPaths,
    nativeTestPath: testPaths.length === 1 ? testPaths[0] : '',
    nativeCompilerSuite: testPaths.some(path => REMOTE_COMMAND_CLASSIFICATION.compilerNativeTestFiles.includes(path)) ? '1' : '0',
    nativeComponent: testComponents.length && testComponents.every(component => component === testComponents[0]) ? testComponents[0] : '',
    stackScope: /^apps\/stack(?:\/|$)/u.test(posix.normalize(slashCwd))
      || args.some(arg => /(?:^|\/)apps\/stack\//u.test(arg.replaceAll('\\', '/'))) ? '1' : '0',
  };
}

export function parseRequiredToolsDeclaration(value) {
  const tools = value.split(',');
  if (tools.some(tool => !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(tool))) {
    const error = new Error('[command-policy] HSTACK_COMMAND_REQUIREMENTS_INVALID: --required-tools must list executable names separated by commas (for example --required-tools=docker,go)');
    error.code = 'HSTACK_COMMAND_REQUIREMENTS_INVALID';
    throw error;
  }
  return [...new Set(tools)];
}

function readCommandPackageJson(packageDir) {
  return JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
}

function resolveSourceTestRequiredTools(repoRoot, component, existingTools = '') {
  let metadata;
  try {
    metadata = readCommandPackageJson(resolve(repoRoot, component));
  } catch (error) {
    if (error.code === 'ENOENT') return existingTools;
    throw error;
  }
  if (!Object.hasOwn(metadata, 'happierSourceTestTools')) return existingTools;
  const tools = metadata.happierSourceTestTools;
  if (!Array.isArray(tools) || tools.some(tool => typeof tool !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(tool))) {
    throw new Error(`[command-policy] ${component}/package.json#happierSourceTestTools must be an array of executable names`);
  }
  return [...new Set([...existingTools.split(/\s+/u).filter(Boolean), ...tools])].join(' ');
}

/** Resolve package-manager references against synchronized repository manifests.
 * Dispatch and publication policy consume the same package identity.
 */
async function resolveCommandPackageDirectory({ cwd, managerCwd = '', workspace = '' }, repoRoot) {
  let packageDir = resolve(repoRoot, String(cwd).replaceAll('\\', '/'), managerCwd.replaceAll('\\', '/') || '.');
  try {
    if (workspace) {
      packageDir = '';
      for (const path of await collectWorkspacePackageJsonPaths(repoRoot)) {
        if (readCommandPackageJson(dirname(path)).name === workspace) { packageDir = dirname(path); break; }
      }
      if (!packageDir) return null;
    }
    const packagePath = relative(resolve(repoRoot), packageDir);
    if (packagePath === '..' || packagePath.startsWith(`..${sep}`) || isAbsolute(packagePath)) return null;
    return packageDir;
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function resolvePackageCommandManifest(commandArgs, { repoRoot = COMMAND_REPO_ROOT, cwd = process.cwd(), manifestContext } = {}) {
  const facts = normalizeCommandArguments(commandArgs, cwd, repoRoot);
  if (facts.binaryContext || facts.dependencyInputWriter === '1' || !facts.script || facts.manager === 'npx' || !['corepack', ...REMOTE_COMMAND_CLASSIFICATION.packageManagerCommands].includes(facts.command)) return null;
  const packageDir = await resolveCommandPackageDirectory({ ...facts, cwd }, repoRoot);
  if (!packageDir) return null;
  try {
    const packageJson = manifestContext?.packageDir === packageDir
      ? manifestContext.packageJson : readCommandPackageJson(packageDir);
    return { packageDir, packageJson, scriptName: facts.script, scriptArguments: facts.scriptArguments };
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function isSelfDispatchingPackageCommand(commandArgs, { repoRoot = COMMAND_REPO_ROOT, cwd = process.cwd() } = {}) {
  const manifest = await resolvePackageCommandManifest(commandArgs, { repoRoot, cwd });
  if (!manifest) return false;
  const { packageDir, packageJson, scriptName } = manifest;
  const scripts = packageJson.scripts;
  const script = scripts?.[scriptName];
  // Match one direct launcher command, never a composite script with local
  // work before or after dispatch. Package manifests remain the authority;
  // no parallel list of public script names or workspace aliases is kept.
  if (scripts?.[`pre${scriptName}`] || scripts?.[`post${scriptName}`]
    || typeof script !== 'string' || /[;&|<>`$\n\r]/u.test(script)) return false;
  const controller = /^\s*node(?:js)?\s+(\S+)\s*$/u.exec(script);
  if (controller && resolveRemoteCommandPolicy(['node', controller[1]], { repoRoot, cwd: packageDir }).controllerDispatcher === '1') return true;
  const match = /^\s*(\S+)\s+--script=\S+(?:\s+[^;&|<>`$\n\r]*)?\s*$/u.exec(script);
  return Boolean(match && resolve(packageDir, match[1]) === resolve(repoRoot, 'apps/stack/bin/hstack-exec'));
}
function staticDirectoryCommand(sequence, options) {
  const directories = sequence?.commands.slice(0, -1);
  if (!directories?.length || !sequence.operators.every(operator => operator === '&&')
    || !directories.every(args => args[0] === 'cd' && args.length === 2 && !/^[-~/]/u.test(args[1]))) return;
  const repoRoot = resolve(options.repoRoot ?? COMMAND_REPO_ROOT);
  const cwd = resolve(repoRoot, options.cwd ?? '.', ...directories.map(args => args[1]));
  const fromRoot = relative(repoRoot, cwd);
  const args = sequence.commands.at(-1);
  if (isAbsolute(fromRoot) || fromRoot === '..' || fromRoot.startsWith(`..${sep}`)
    || ['sh', 'bash'].includes(commandBasename(args[0]))) return;
  return { args, cwd, repoRoot };
}

function exactShellPlan(args, options) {
  if (!['sh', 'bash'].includes(commandBasename(args[0])) || !['-c', '-lc'].includes(args[1])) return;
  // The Today contract passes its file as a final positional argument. Only
  // inspect the literal command prefix, without expanding the shell.
  const script = args[2]?.replace(/\s+"\$[1-9]"\s*$/u, '') ?? '';
  const sequence = workspaceBuildSequence(script);
  const payload = sequence?.commands.length === 1
    ? { args: sequence.commands[0], ...options }
    : staticDirectoryCommand(sequence, options);
  return { script, sequence, payload };
}

function initialCommandPolicy(facts) {
  return applyCommandRules(facts, COMMAND_RULES, { ...DEFAULT_COMMAND_POLICY });
}

function applyComponentRules(facts, policy, repoRoot, packageDir) {
  if (facts.managerCwd && !packageDir) {
    const managerCwd = facts.managerCwd.replaceAll('\\', '/');
    facts.component = managerCwd.startsWith('/') ? managerCwd : posix.join(facts.component, managerCwd);
  }
  else if (policy.kind === 'typecheck' && facts.project) {
    const projectDir = compilerProjectDirectory(facts.project);
    facts.component = projectDir.startsWith('/') ? projectDir : posix.join(facts.component, projectDir);
  }
  if (policy.componentOverride) facts.component = policy.componentOverride;
  else if (policy.componentFromNative === '1' && facts.nativeComponent) facts.component = facts.nativeComponent;
  facts.component = normalizeCommandPath(facts.component);
  const normalizedRepoRoot = normalizeCommandPath(repoRoot);
  if (facts.component === normalizedRepoRoot) facts.component = '.';
  else if (facts.component.startsWith(normalizedRepoRoot + '/')) facts.component = facts.component.slice(normalizedRepoRoot.length + 1);
  facts.packageComponent = facts.component.startsWith('packages/') ? '1' : '0';
  applyCommandRules(facts, FINAL_COMMAND_RULES, policy);
}

function playwrightUiClass(facts, repoRoot) {
  const root = 'packages/tests';
  const config = win32.isAbsolute(facts.config)
    ? posix.relative(normalizeCommandPath(repoRoot), facts.config) : posix.join(root, facts.config);
  const nodeRunner = ['node', 'nodejs'].includes(facts.command) || facts.managerNode === '1';
  return (facts.executableVerb === 'playwright:test'
    || (nodeRunner && facts.entryRepositoryPath === `${root}/scripts/run-playwright-with-heartbeat.mjs`))
    ? resolvePlaywrightUiAdmissionClass(config) : undefined;
}

function cliSessionTestPreparation(toolsRepoRoot, requiredTools, preparationScope = 'host-native') {
  return {
    preparationScope,
    requiredTools: resolveSourceTestRequiredTools(toolsRepoRoot, 'apps/cli', requiredTools),
  };
}

/** Shared demand for native custody used by daemon Sessions in composed tests. */
export function resolveSessionTestPreparation(facts, policy, {
  repoRoot, toolsRepoRoot = repoRoot, env, launchesCliFromSource, readTestSources,
}) {
  const root = 'packages/tests';
  const packageDir = resolve(repoRoot, facts.component);
  const inTestPackage = packageDir === resolve(repoRoot, root);
  let browserClass = inTestPackage ? playwrightUiClass(facts, repoRoot) : undefined;
  if (!browserClass && facts.script && facts.family === 'test' && (inTestPackage || facts.workspace)) {
    // Exact placement and the synchronous projection have not expanded the
    // package alias yet. Resolve a literal runner from its owning manifest.
    let manifest;
    try { manifest = readCommandPackageJson(resolve(repoRoot, root)); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const script = manifest?.scripts?.[facts.script];
    if ((!facts.workspace || facts.workspace === manifest?.name) && typeof script === 'string') {
      const commands = workspaceBuildCommands(script);
      if (commands?.length === 1) {
        const [args] = commands;
        const payload = /^[A-Za-z_][A-Za-z0-9_]*=/u.test(args[0]) ? ['env', ...args] : args;
        browserClass = playwrightUiClass(normalizeCommandArguments([...payload, ...facts.scriptArguments], root, repoRoot), repoRoot);
      }
    }
  }
  if (!browserClass && facts.component !== root) return {};
  const config = win32.isAbsolute(facts.config)
    ? posix.relative(normalizeCommandPath(repoRoot), facts.config) : posix.join(root, facts.config);
  if (browserClass) {
    // The Yarn predecessor uses this config without registering source runtime.
    return { ...cliSessionTestPreparation(toolsRepoRoot, policy.requiredTools), sourceTest: !isYarnWorkspace(readCommandPackageJson(repoRoot)),
      resourceClass: browserClass };
  }
  if (policy.workerTool !== 'vitest' || policy.generatorCheck !== '0') return {};
  const sourceEnv = { ...env, ...facts.commandEnvironment };
  const coreSlow = config === `${root}/vitest.core.slow.config.ts`;
  const heartbeat = facts.entryRepositoryPath === VITEST_HEARTBEAT_RUNNER;
  if (!coreSlow && !heartbeat && policy.kind !== 'source-test') return {};
  const selected = readSelectedVitestHostRequirements(facts.vitestArguments, packageDir, readTestSources);
  const requiredTools = [...new Set([...policy.requiredTools.split(/\s+/u).filter(Boolean), ...selected.requiredTools])].join(' ');
  // The composed runner still runs its shared setup and fixture processes, even for one spec.
  const demand = { requiredTools, ...(heartbeat && { resourceClass: policy.heavyClass }) };
  if (coreSlow) Object.assign(sourceEnv, resolveCoreSlowSourceModeDefaults(sourceEnv));
  const sourceVitest = launchesCliFromSource ?? shouldUseCliSourceEntrypoint(sourceEnv);
  if (coreSlow && sourceVitest && !sourceTestNativeScope(root,
    namedTestPositionals(facts.vitestArguments), normalizeCommandPath(packageDir))) {
    return { ...demand, ...cliSessionTestPreparation(toolsRepoRoot, requiredTools, 'session-targets') };
  }
  return sourceVitest || selected.hostNative ? { ...demand, ...cliSessionTestPreparation(toolsRepoRoot, requiredTools) } : demand;
}

function isDirectShellCommand(args) {
  return ['node', 'nodejs', 'corepack', 'hstack-exec',
    ...REMOTE_COMMAND_CLASSIFICATION.packageManagerCommands].includes(commandBasename(args[0]));
}

function exactCommandPolicy(args, options) {
  const facts = normalizeCommandArguments(args, options.cwd, options.repoRoot);
  const policy = initialCommandPolicy(facts);
  applyComponentRules(facts, policy, options.repoRoot);
  // runAdmittedPhase prepares Vitest as a source test even when the sparse
  // submitter lacks the config that ordinary placement would inspect.
  if (policy.workerTool === 'vitest') policy.kind = 'source-test';
  // A shard of an unfiltered compiler suite can still execute the compiler.
  // The shard environment controls distribution, not file selection.
  const fullCompilerSuite = policy.compilerSuite === '1' && facts.vitestArguments.every(arg => arg === 'run');
  const compilerClass = policy.kind === 'typecheck' || policy.heavyClass === 'package-dist' || fullCompilerSuite
    ? policy.heavyClass : undefined;
  return { facts, policy, compilerClass, fullCompilerSuite };
}

// A prepared checkout can still launch a typecheck or install during the
// payload. A build writes its outputs a little at a time once the checkout is
// prepared (nl3 2026-12-23: an exact CLI build wrote 5-20 MiB/min for 50 min),
// so like a test it gives back its install space after setup.
export function exactPayloadWrites(args, { repoRoot, cwd, resourceClass, validationKind }) {
  if (validationKind === 'typecheck' || resourceClass === 'runtime-build') return true;
  const options = { repoRoot, cwd };
  const payload = exactShellPlan(args, options)?.payload ?? { args, ...options };
  const { facts, policy } = exactCommandPolicy(payload.args, payload);
  if (policy.payloadDiskWrites === '1' || policy.commandClass === 'dependency-install' || policy.commandClass === 'dependency-input-writer'
    || policy.kind === 'typecheck') return true;
  // The external authoring fixture runs a package install inside its test.
  return facts.entryRepositoryPath === 'packages/plugin-ui/scripts/validateExternalAuthoringFixture.mjs'
    || (facts.component === 'packages/plugin-ui' && facts.script.startsWith('test:external-authoring:'));
}

function exactCompilerPreparation(steps) {
  if (!steps.every(({ policy }) => policy.kind === 'typecheck')) return {};
  return {
    validationKind: 'typecheck',
    ...(steps.some(({ facts }) => facts.component === 'apps/ui') ? { prepareUiCompilerBundles: true } : {}),
  };
}

// Reporter flags can only be passed to a Vitest executable with known argv.
function directVitestFacts(args, cwd) {
  const facts = normalizeCommandArguments(args, cwd, COMMAND_REPO_ROOT);
  if (facts.command === 'vitest' || (['vitest.mjs', 'run-vitest-with-heartbeat.mjs'].includes(facts.entry)
    && (['node', 'nodejs', 'tsx'].includes(facts.command) || facts.managerNode === '1'))) return facts;
}

export function isDirectVitestCommand(args, cwd) {
  return Boolean(directVitestFacts(args, cwd));
}

function packageVitestFacts(args, component) {
  const facts = directVitestFacts(args, component);
  if (!facts || facts.resolverOverride !== '0' || facts.component !== component
    || facts.managerCwd || facts.workspace || facts.binaryContext?.workspace) return;
  return facts;
}

// Replica writes never return to the checkout that supplied the test.
function writesTestSources(facts) {
  return facts.vitestArguments.some(arg => arg === '-u' || arg === '--update' || arg.startsWith('--update='))
    || Object.keys(facts.commandEnvironment ?? {}).some(name => name.startsWith('UPDATE_'));
}

// Keep option values (notably -t and --config) out of file selection. The
// caller may need the original positions to omit new files on a baseline.
export function directVitestSelection(args, component, { readOnly = false } = {}) {
  const facts = packageVitestFacts(args, component);
  if (!facts || (readOnly && writesTestSources(facts))) return;
  const tokens = facts.vitestArguments;
  const offset = args.length - tokens.length;
  const indices = [];
  const filters = ['related', 'watch', 'dev'].includes(tokens[0]) ? []
    : namedTestPositionals(tokens, index => indices.push(offset + index));
  const config = tokens.some(arg => arg === '--config' || arg.startsWith('--config=') || arg.startsWith('-c'))
    ? facts.config : undefined;
  return { config, filters, indices };
}

// Only a direct run rooted in the prepared package has an unambiguous config.
export function resolveDirectVitestConfig(args, component, cwd = component) {
  const facts = directVitestFacts(args, cwd);
  if (!facts || facts.resolverOverride !== '0' || facts.workspace || facts.binaryContext?.workspace
    || posix.join(facts.component, facts.managerCwd.replaceAll('\\', '/')) !== component) return;
  return facts.config;
}

export function resolveExactTreeRunnerPlacement(commandArgs, options) {
  const { resourceClass: declaredClass, readTestSources } = options;
  const component = options.cwd?.split('/').slice(0, 2).join('/');
  const validationClass = declaredClass ?? ({ 'apps/ui': 'focused-validation-ui', 'apps/cli': 'focused-validation-cli' }[component]
    ?? 'focused-validation');
  if (!commandArgs.length) return { resourceClass: validationClass };
  let args = commandArgs;
  const shell = exactShellPlan(commandArgs, options);
  if (shell) {
    const { script, sequence, payload } = shell;
    if (!payload) {
      // A redirected build can run before an opaque failure handler. Only
      // inspect the literal first command when the full chain is unknown.
      let commands = script.includes('#') ? undefined : sequence?.commands;
      if (!commands) {
        const redirect = script.indexOf('>');
        if (redirect < 0) return { resourceClass: validationClass };
        const prefix = script.slice(0, redirect).replace(/\s+\d+$/u, '');
        commands = workspaceBuildSequence(prefix)?.commands;
        if (commands?.length !== 1) return { resourceClass: validationClass };
      }
      if (!commands.every(isDirectShellCommand)) return { resourceClass: validationClass };
      const steps = commands.map(step => exactCommandPolicy(step, options));
      return {
        resourceClass: declaredClass ?? (largestHeavyweightClass(...steps.map(step => step.compilerClass)) || validationClass),
        ...(sequence ? exactCompilerPreparation(steps) : {}),
      };
    }
    args = payload.args;
    options = payload;
  }
  // Exact placement precedes dependency preparation. Compiler and Vitest
  // refinements belong to the judged tree, not the controller checkout.
  const { facts, policy, compilerClass, fullCompilerSuite } = exactCommandPolicy(args, options);
  // Sparse callers can omit apps/cli. The coordinating launcher supplies
  // the tool declaration used for placement before the judged tree is installed.
  const { preparationScope, resourceClass, requiredTools = policy.requiredTools } = resolveSessionTestPreparation(facts, policy, {
    repoRoot: options.repoRoot, toolsRepoRoot: COMMAND_REPO_ROOT, env: options.env, readTestSources,
  });
  return { resourceClass: resourceClass ? largestHeavyweightClass(resourceClass, declaredClass)
    : declaredClass ?? compilerClass ?? validationClass, requiredTools,
    ...exactCompilerPreparation([{ facts, policy }]),
    // The broker keeps this suite's peak apart from the class's typechecks.
    ...(fullCompilerSuite ? { compilerTestSuite: true } : {}),
    ...(preparationScope ? { preparationScope } : {}) };
}

export function resolveCoherenceCompilerClass(projects, { repoRoot, scope }) {
  if (scope === 'tooling') return 'compilation';
  if (scope !== 'scoped' || projects.length !== 1 || normalizeCommandPath(projects[0]) === '.') {
    return COMMIT_TYPE_COHERENCE_ADMISSION_CLASS;
  }
  const { resourceClass } = resolveExactTreeRunnerPlacement(['pnpm', 'run', 'typecheck'], { repoRoot, cwd: projects[0] });
  return isTypeScriptCompilationClass(resourceClass) ? resourceClass : 'compilation';
}

export function resolveRemoteCommandPolicy(commandArgs, { cwd = '.', repoRoot = COMMAND_REPO_ROOT, env = process.env, packageDir } = {}) {
  return resolveCommandPolicyContext(commandArgs, { cwd, repoRoot, env, packageDir }).policy;
}

// The synchronous classifier uses authored source only. Complete launcher
// policy resolution refines test selections after dependency publication.
function resolveCommandPolicyContext(commandArgs, {
  cwd = '.', repoRoot = COMMAND_REPO_ROOT, env = process.env, packageDir, capturedVitestPreparation,
} = {}) {
  cwd = packageDir ?? cwd;
  let facts = normalizeCommandArguments(commandArgs, cwd, repoRoot);
  if (['node', 'nodejs'].includes(facts.command) && facts.entryRepositoryPath === 'scripts/workspaces/buildTypeScriptPackageDist.mjs') {
    const entryIndex = commandArgs.findIndex(arg => commandBasename(arg) === facts.entry);
    const compilerArgs = resolveWorkspaceTypeScriptCompilerArgs({ compilerArgs: commandArgs.slice(entryIndex + 1), env });
    facts = normalizeCommandArguments([...commandArgs.slice(0, entryIndex + 1), ...compilerArgs], cwd, repoRoot);
  }
  const policy = initialCommandPolicy(facts);
  if (policy.compilerLeaf === '1' && !facts.project && facts.entryArguments.includes('--noEmit')) {
    // The compiler owns option arity: an option value ending in .ts is not a
    // source root. Load its retained parsing API only for explicit leaf checks.
    const { parseCommandLine } = createRequire(import.meta.url)('typescript');
    const parsed = parseCommandLine(facts.entryArguments);
    facts.singleRootNoEmit = parsed.errors.length === 0 && parsed.options.noEmit === true
      && !parsed.options.project && parsed.fileNames.length === 1 ? '1' : '0';
  }
  applyComponentRules(facts, policy, repoRoot, packageDir);
  let skipCompilerSetup = false;
  let preparation;
  if ((facts.component === 'apps/cli' || policy.kind === 'runtime') && policy.workerTool === 'vitest'
    && policy.runnerKnown === '1' && facts.resolverOverride === '0' && policy.generatorCheck === '0'
    && !win32.isAbsolute(facts.config)) {
    // Resolve the config from Vitest's package cwd, including sibling config
    // files that travel with the checkout to the worker.
    let configPath = posix.join(facts.component, facts.config);
    // Vitest itself continues to the root configuration when a package has none.
    if (facts.config === 'vitest.config.ts' && facts.component.startsWith('packages/')
      && !existsSync(join(repoRoot, configPath)) && !existsSync(join(repoRoot, facts.component, 'vitest.config.mts'))) configPath = facts.config;
    preparation = configPath === '..' || configPath.startsWith('../') ? null
      : readVitestSourcePreparation(repoRoot, join(repoRoot, configPath), { ...env, ...facts.commandEnvironment });
    const skipBuild = isCliTestBuildSkipped(env);
    if (preparation && (!preparation.buildsDist || skipBuild)) {
      policy.kind = 'source-test';
      policy.workspaceLock = '';
      // The full setup's compiler demand disappears only when setup itself
      // skips publication. Explicit enclosing reservations remain authoritative.
      skipCompilerSetup = preparation.buildsDist && skipBuild;
    }
  }
  if (facts.executorContext && !policy.heavyClass) {
    policy.validation = '1';
    policy.heavyClass = 'validation';
    policy.commandClass = facts.component === '.' ? 'full-validation' : 'targeted-validation';
  }
  if (facts.executorContext && policy.workerTool === 'rg') {
    // Placement needs the payload tool, but its argv governor belongs at
    // the executable leaf rather than the enclosing executor's options.
    policy.requiredTools = [...policy.requiredTools.split(/\s+/u).filter(Boolean), 'rg'].join(' ');
    policy.workerTool = '';
  }
  policy.requiredTools = [...new Set([...policy.requiredTools.split(/\s+/u).filter(Boolean),
    ...(facts.declaredRequiredTools ?? [])])].join(' ');
  // Only the original argv can reuse its captured facts, even if this resolver
  // forwards the same options into nested commands.
  const capturedPreparation = capturedVitestPreparation?.command === commandArgs ? capturedVitestPreparation : undefined;
  if (!capturedPreparation && (policy.kind === 'source-test' || facts.component === 'apps/cli')
    && policy.workerTool === 'vitest' && policy.generatorCheck === '0') {
    policy.requiredTools = resolveSourceTestRequiredTools(repoRoot, facts.component, policy.requiredTools);
  }
  const sessionPreparation = capturedPreparation ?? resolveSessionTestPreparation(facts, policy, {
    repoRoot, env, launchesCliFromSource: preparation?.launchesCliFromSource,
  });
  if (sessionPreparation.requiredTools !== undefined) policy.requiredTools = sessionPreparation.requiredTools;
  if (sessionPreparation.preparationScope) {
    policy.preparationScope = sessionPreparation.preparationScope;
    if (sessionPreparation.sourceTest !== undefined) Object.assign(policy, {
      kind: sessionPreparation.sourceTest ? 'source-test' : 'runtime', runnerKnown: '1',
      testRunner: '1', browserRunner: '1', preparationBuildMode: 'qa-runtime',
      heavyClass: largestHeavyweightClass(sessionPreparation.resourceClass, policy.heavyClass),
    });
  }
  if (['node', 'nodejs'].includes(facts.command) && facts.nativeTest === '1' && facts.nativeTestPaths.length) {
    const demand = readNativeTestPreparationDemand(repoRoot, facts.nativeTestPaths, { sourceCondition: facts.sourceCondition === '1',
      declaredOnly: facts.nativeLoader === '1' || Boolean(env.NODE_OPTIONS) });
    if (demand) Object.assign(policy, { kind: 'source-test',
      bootstrap: demand.requiresDependencyBootstrap ? '1' : '0',
      heavyClass: policy.heavyClass === 'validation'
        ? demand.requiresDependencyBootstrap || demand.hasProcessBoundary ? 'validation' : 'native-source-test'
        : policy.heavyClass });
  }
  if (policy.testRunner === '1' && writesTestSources(facts)) policy.sourceUpdate = '1';
  if (facts.entryRepositoryPath === 'apps/cli/scripts/buildPublication.mjs' && policy.selfPublisher === '1') {
    // The publication owner defines its ordered strict producers. Metadata
    // consumes those actual steps rather than maintaining a second sequence.
    for (const step of resolveCliPublicationBuildSteps({ repoRoot })) {
      const child = resolveRemoteCommandPolicy([step.command, ...step.args], { repoRoot, cwd: step.cwd, env: { ...env, ...step.env } });
      if (!policy.heavyClass || resolveHeavyweightMemoryFloorKiB(child.heavyClass) > resolveHeavyweightMemoryFloorKiB(policy.heavyClass)) policy.heavyClass = child.heavyClass;
    }
    if (HEAVYWEIGHT_COMPILE_CLASSES.includes(policy.heavyClass)) policy.localCompile = '1';
  }
  if (facts.component === 'apps/ui' && !facts.managerCwd && !facts.workspace && !facts.binaryContext?.workspace) {
    const directNode = ['node', 'nodejs'].includes(facts.command) && facts.nativeTest === '1'
      && facts.nativeTestPaths.length > 0;
    const directNodeVitest = directVitestFacts(commandArgs, cwd) && facts.resolverOverride === '0'
      && facts.config === 'vitest.config.ts';
    if (directNode || directNodeVitest) {
      // The default Vitest resolver loads authored locale modules. Its native
      // and Expo Router overrides select platform siblings with compiled maps.
      const testEnv = { ...env, ...facts.commandEnvironment };
      policy.uiAssetPreparation = directNodeVitest && !testEnv.HAPPIER_UI_TEST_NATIVE_PLATFORM && !testEnv.HAPPIER_UI_TEST_REAL_EXPO_ROUTER
        ? 'source-modules-authored' : 'source-modules';
    }
  }
  return { policy: { ...policy, component: normalizeCommandPath(facts.component) }, facts, skipCompilerSetup };
}

// A shell batch is a test run when any static phase is one, including phases
// after a `cd` that placement does not model (`cd apps/ui && npx vitest run …`).
async function shellBatchRunsTests(commandArgs, options) {
  if (!['sh', 'bash'].includes(commandBasename(commandArgs[0] ?? ''))) return false;
  const phases = await readShellCommandPrefix(commandArgs, {
    repoRoot: resolve(options.repoRoot ?? COMMAND_REPO_ROOT), cwd: options.cwd ?? process.cwd(),
  });
  return phases.some(args => resolveRemoteCommandPolicy(args, options).testRunner === '1');
}

// The controller's local-test escape hatch (P03 ORCH 2026-11-18) admits only a
// named selection: one or two existing test files, never a suite, directory or
// glob. Runner options that take a value must not be mistaken for a file.
const LOCAL_TEST_FILE_LIMIT = 2;
const LOCAL_TEST_VALUE_OPTIONS = new Set(['-t', '--testNamePattern', '-c', '--config', '--project', '--root', '-r',
  '--dir', '--reporter', '--pool', '--maxWorkers', '--environment', '--outputFile', '--shard',
  '--exclude', '--test-name-pattern', '--test-reporter', '--test-reporter-destination', '--import', '--require',
  '--grep', '-g', '--workers', '-j', '--timeout', '--retries', '--testTimeout', '--hookTimeout', '--mode',
  '--conditions', '-C']);
const LOCAL_TEST_SUBCOMMANDS = new Set(['run', 'watch', 'dev', 'related', 'test']);
const LOCAL_TEST_RUNNER_ENTRIES = new Set(['vitest.mjs', 'run-vitest-with-heartbeat.mjs', 'run-playwright-with-heartbeat.mjs']);

function namedTestPositionals(tokens, onPosition) {
  const positional = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === '--') continue;
    if (token.startsWith('-')) {
      if (!token.includes('=') && LOCAL_TEST_VALUE_OPTIONS.has(token)) index++;
      continue;
    }
    if (LOCAL_TEST_RUNNER_ENTRIES.has(commandBasename(token))) continue;
    if (!positional.length && LOCAL_TEST_SUBCOMMANDS.has(token)) continue;
    onPosition?.(index);
    positional.push(token);
  }
  return positional;
}

function readTestFileSource(path) {
  try { return [readFileSync(path, 'utf8')]; }
  catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) return [];
    throw error;
  }
}

function readSelectedVitestHostRequirements(args, packageDir, readTestSources = readTestFileSource) {
  const requiredTools = new Set();
  let hostNative = false;
  for (const filter of namedTestPositionals(args)) {
    const path = resolve(packageDir, filter.replace(/:\d+(?::\d+)?$/u, ''));
    const fromPackage = relative(packageDir, path);
    if (fromPackage === '..' || fromPackage.startsWith(`..${sep}`) || isAbsolute(fromPackage)
      || !/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(fromPackage)) continue;
    for (const source of readTestSources(path)) {
      hostNative ||= nativeTestPreparationDeclaration(path, source) === 'host-native';
      const tools = nativeTestRequiredToolsDeclaration(source);
      if (tools) for (const tool of parseRequiredToolsDeclaration(tools)) requiredTools.add(tool);
    }
  }
  return { hostNative, requiredTools };
}

/** @returns {Promise<{ files: string[] } | { refusal: string }>} repo-relative files, or why the selection is not one. */
export async function resolveLocalTestSelection(commandArgs, { repoRoot = COMMAND_REPO_ROOT, cwd = process.cwd() } = {}) {
  let args = commandArgs.map(String);
  if (args[0] === '--') args = args.slice(1);
  if (args[0]?.startsWith('--script=')) args = ['pnpm', 'run', '--silent', args[0].slice(9), ...args.slice(1).filter((arg, index) => index || arg !== '--')];
  if (commandBasename(args[0]) === 'env') {
    let index = 1;
    while (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(args[index] ?? '')) index++;
    args = args.slice(index);
  }
  const command = commandBasename(args[0]);
  if (['sh', 'bash', 'hstack-exec'].includes(command)) return { refusal: 'name the test runner directly, not through a shell or launcher' };
  const facts = normalizeCommandArguments(args, cwd, repoRoot);
  if (facts.binaryContext) {
    const directory = await resolveCommandPackageDirectory(facts.binaryContext, repoRoot);
    return resolveLocalTestSelection(facts.binaryContext.args, { repoRoot, cwd: directory ?? resolve(repoRoot, facts.binaryContext.cwd) });
  }
  let base = resolve(repoRoot, cwd);
  let tokens = args.slice(1);
  if (facts.hasScript === '1') {
    const manifest = await resolvePackageCommandManifest(args, { repoRoot, cwd });
    if (manifest?.packageDir) base = resolve(repoRoot, manifest.packageDir);
    tokens = facts.scriptArguments;
  }
  const positional = namedTestPositionals(tokens);
  if (!positional.length) return { refusal: 'a run without named test files is a suite' };
  if (positional.length > LOCAL_TEST_FILE_LIMIT) return { refusal: `at most ${LOCAL_TEST_FILE_LIMIT} named test files` };
  const root = resolve(repoRoot);
  const files = [];
  for (const value of positional) {
    if (/[*?[\]{}]/u.test(value)) return { refusal: `globs are not named files: ${value}` };
    const path = resolve(base, value);
    let stat = null;
    try { stat = statSync(path); } catch {}
    if (!stat?.isFile()) return { refusal: `not an existing test file: ${value}` };
    const fromRoot = relative(root, path);
    if (!fromRoot || fromRoot.startsWith('..') || isAbsolute(fromRoot)) return { refusal: `outside the repository: ${value}` };
    const relativePath = fromRoot.split(sep).join('/');
    if (!/^(?:apps\/stack\/scripts|scripts)\/.+\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(relativePath)) {
      return { refusal: 'the local test exception is for tooling self-tests' };
    }
    files.push(relativePath);
  }
  return { files };
}

/** Finite work owns its publication resources. Finite validation also reads the
 * installed tree through checkout links for its whole run (a test resolves its
 * mocks and later imports through them), so it holds one dependency generation
 * start to end: a switch waits for it, and it waits for a switch in progress.
 * Dependency-input writers retain exclusion instead. */
export function resolveCommandWorkspaceLocks(policy, repoRoot, env = process.env) {
  const writer = ['dependency-input-writer', 'dependency-install'].includes(policy.commandClass);
  const dependencyLockPath = () => resolveDependencyRefreshLockPath(repoRoot, env);
  return [
    ...(policy.workspaceLock ? [{ path: resolve(repoRoot, policy.workspaceLock) }] : []),
    ...(writer ? [{ kind: 'dependency-input-writer', installDir: repoRoot, path: dependencyLockPath() }]
      : policy.validation === '1' && policy.bootstrap === '1' && policy.selfPublisher !== '1'
        ? [{ kind: 'dependency', installDir: repoRoot, stableCheckout: true, path: dependencyLockPath() }] : []),
  ];
}

// A batch may have an opaque payload after a statically known publisher. Its
// prefix still constrains placement, without granting admission ownership or
// rewriting shell state. Stop before anything that could change that state.
async function resolveShellPrefixPlacementClass(commandArgs, options) {
  if (!['sh', 'bash'].includes(commandBasename(commandArgs[0] ?? ''))) return '';
  const commands = await readShellCommandPrefix(commandArgs, {
    repoRoot: resolve(options.repoRoot ?? COMMAND_REPO_ROOT), cwd: options.cwd ?? process.cwd(),
  });
  let placementHeavyClass = '';
  for (const args of commands) {
    if (!isDirectShellCommand(args)) break;
    const child = await resolvePackageCommandPolicy(args, options);
    if (!child.heavyClass && !child.placementHeavyClass) break;
    placementHeavyClass = largestHeavyweightClass(placementHeavyClass, child.placementHeavyClass, child.heavyClass);
  }
  return placementHeavyClass;
}

/** Declare the full local package build before its publisher acquires leases.
 * Script names and lifecycle hooks come from the manifest; compiler envelopes
 * and source/strict argv remain owned by the canonical command/emit policies.
 * Light generators retain their command policy. A new compiler entry point
 * must be classified there, rather than hidden behind a light generator.
 */
async function resolveWorkspacePackageScriptPolicy({ packageJson, cwd = process.cwd(), env = process.env, repoRoot = COMMAND_REPO_ROOT, scriptName = 'build', scriptArguments = [], visitingScripts, preparingValidation = false } = {}) {
  let admissionClass = '';
  let knownAdmissionClass = '';
  let placementHeavyClass = '';
  let placement = 'worker-eligible', commandClass = '';
  let sawPublisher = false;
  let selfPublisher = true;
  const requiredTools = new Set();
  const include = (candidate, known = true) => {
    if (!candidate) return;
    if (known) knownAdmissionClass = largestHeavyweightClass(knownAdmissionClass, candidate);
    const candidateFloor = resolveHeavyweightMemoryFloorKiB(candidate);
    const currentFloor = admissionClass ? resolveHeavyweightMemoryFloorKiB(admissionClass) : 0;
    if (candidateFloor > currentFloor || (candidateFloor === currentFloor
      && HEAVYWEIGHT_COMPILE_CLASSES.includes(candidate) && !HEAVYWEIGHT_COMPILE_CLASSES.includes(admissionClass))) {
      admissionClass = candidate;
    }
  };
  const visiting = visitingScripts ?? new Set();
  let preparesUiBrowserBundles = false;
  const visit = async (name, packageDir, metadata, forwardedArguments = [], preparingValidation = false) => {
    const scripts = metadata?.scripts ?? {};
    let payloadPolicy;
    const hasLifecycleHooks = `pre${name}` in scripts || `post${name}` in scripts;
    const identity = `${packageDir}\0${name}`;
    if (visiting.has(identity) || typeof scripts[name] !== 'string') { include('compilation', false); selfPublisher = false; return; }
    visiting.add(identity);
    // A validation/build may regenerate source as ephemeral compile input.
    // Only an explicit publication delivers tracked files to the checkout.
    const preparationOnly = preparingValidation || resolveRemoteCommandPolicy(['pnpm', 'run', name], {
      cwd: packageDir, repoRoot, env,
    }).validation === '1';
    for (const hook of [`pre${name}`, name, `post${name}`]) {
      if (hook !== name && !(hook in scripts)) continue;
      const commands = typeof scripts[hook] === 'string' ? workspaceBuildCommands(scripts[hook]) : null;
      if (!commands) { include('compilation', false); selfPublisher = false; continue; }
      for (const [index, command] of commands.entries()) {
        const args = hook === name && index === commands.length - 1 ? [...command, ...forwardedArguments] : command;
        const directPayload = !hasLifecycleHooks && hook === name && commands.length === 1;
        const facts = normalizeCommandArguments(args, packageDir, repoRoot);
        if (['node', 'nodejs'].includes(facts.command)
          && facts.entryRepositoryPath === 'apps/ui/scripts/prepareUiBrowserBundles.mjs') {
          preparesUiBrowserBundles = true;
        }
        const policy = await resolveComposedCommandPolicy(args, { cwd: packageDir, repoRoot, env, visitingScripts: visiting,
          manifestContext: { packageDir, packageJson: metadata } });
        if (policy.placement === 'primary-only' && !(preparationOnly && policy.generator === '1')) {
          placement = policy.placement; commandClass = policy.commandClass;
        }
        for (const tool of policy.requiredTools.split(/\s+/u).filter(Boolean)) requiredTools.add(tool);
        // Executor composition already resolved its payload's cwd and graph.
        // Do not visit the same script again under the caller's metadata.
        const dispatchedScript = !facts.executorContext && facts.command === 'hstack-exec'
          ? args.find(arg => arg.startsWith('--script='))?.slice('--script='.length) : '';
        if (dispatchedScript) {
          const forwarded = args.slice(args.findIndex(arg => arg.startsWith('--script=')) + 1);
          if (forwarded[0] === '--') forwarded.shift();
          const child = await visit(dispatchedScript, packageDir, metadata, forwarded, preparationOnly);
          if (directPayload) payloadPolicy = child;
          continue;
        }
        if (!facts.executorContext && facts.script && REMOTE_COMMAND_CLASSIFICATION.packageManagerCommands.includes(facts.manager)) {
          if (facts.manager === 'npx') { include('compilation', false); selfPublisher = false; }
          else if (facts.managerCwd || facts.workspace) {
            const referenced = await resolvePackageCommandManifest(args, { repoRoot, cwd: packageDir });
            if (referenced) {
              const child = await visit(referenced.scriptName, referenced.packageDir, referenced.packageJson, referenced.scriptArguments, preparationOnly);
              if (directPayload) payloadPolicy = child;
            }
            else { include('compilation', false); selfPublisher = false; }
          } else {
            const child = await visit(facts.script, packageDir, metadata, facts.scriptArguments, preparationOnly);
            if (directPayload) payloadPolicy = child;
          }
          continue;
        }
        const wrapperScript = !facts.executorContext && facts.entry === 'bundleWorkspaceDeps.mjs'
          ? args.find(arg => arg.startsWith('--run-script='))?.slice('--run-script='.length) : '';
        if (wrapperScript) {
          if (policy.selfPublisher === '1') sawPublisher = true;
          else selfPublisher = false;
          await visit(wrapperScript, packageDir, metadata, [], preparationOnly);
          continue;
        }
        // Unclassified Node entries are the manifest's light generators.
        // Unknown shell/executable commands can change cwd or launch work we
        // cannot expand, so they retain the existing general compile floor.
        if (!policy.heavyClass && !['node', 'nodejs'].includes(facts.command)) {
          include('compilation', false);
          selfPublisher = false;
        }
        include(policy.heavyClass);
        if (directPayload) payloadPolicy = policy;
        placementHeavyClass = largestHeavyweightClass(placementHeavyClass, policy.placementHeavyClass);
        if (policy.selfPublisher === '1') sawPublisher = true;
        else if (policy.localCompile === '1' && policy.compilerLeaf !== '1') selfPublisher = false;
      }
    }
    visiting.delete(identity);
    return payloadPolicy;
  };
  const payloadPolicy = await visit(scriptName, resolve(cwd), packageJson, scriptArguments, preparingValidation);
  return { placement, commandClass, admissionClass, knownAdmissionClass, placementHeavyClass, selfPublisher: selfPublisher && sawPublisher,
    preparesUiBrowserBundles,
    requiredTools: [...requiredTools].join(' '), payloadPolicy };
}

export async function resolveWorkspacePackageBuildAdmissionClass(options = {}) {
  // Finite publication still fails closed for an unresolved/light-only build;
  // ordinary manifest aliases carry only demand actually found in their graph.
  return (await resolveWorkspacePackageScriptPolicy(options)).admissionClass || 'compilation';
}

/** Unlike target dispatch, finite publication owns only the payload envelope.
 * Resolve selected-host manifests after placement, never route it on the
 * controller merely because a descendant owns joint admission.
 */
export async function isSelfPublishingPackageCommand(commandArgs, options = {}) {
  const manifest = await resolvePackageCommandManifest(commandArgs, options);
  if (!manifest) return false;
  return (await resolveWorkspacePackageScriptPolicy({ ...options, ...manifest, cwd: manifest.packageDir })).selfPublisher;
}

function refuseRawProjectCompiler(facts, repoRoot) {
  const args = facts.rawCompilerArguments;
  if (!args) return;
  // Use TypeScript's option arity so a .ts option value cannot look like an
  // explicitly named root. A response file is opaque on the controller.
  const { parseCommandLine } = createRequire(import.meta.url)('typescript');
  const parsed = parseCommandLine(args, () => undefined);
  const build = args.some(arg => /^(-b|--build)$/iu.test(arg));
  if (!build && (parsed.options.help || parsed.options.version || parsed.options.showConfig)) return;
  if (!build && !facts.project && !parsed.options.project && parsed.fileNames.length
    && !args.some(arg => arg.startsWith('@'))) return;
  const component = path => path.match(/^(apps\/[\w.-]+|packages\/(?:plugins\/)?[\w.-]+)(?:\/|$)/u)?.[1];
  const fromRoot = path => normalizeCommandPath(relative(repoRoot, path));
  const cwd = resolve(repoRoot, facts.component);
  const projectOwner = facts.project && component(fromRoot(resolve(cwd, compilerProjectDirectory(facts.project))));
  const owner = projectOwner || component(fromRoot(cwd));
  const command = owner ? `pnpm --dir ${owner} run typecheck` : 'pnpm run typecheck';
  const error = new Error(`[command-policy] HSTACK_RAW_PROJECT_TYPECHECK_REFUSED: raw project compiler checks are refused. From the repository root, use \`${command}\` for the admitted package check.`);
  error.code = 'HSTACK_RAW_PROJECT_TYPECHECK_REFUSED';
  throw error;
}

async function resolveComposedCommandPolicy(commandArgs, options) {
  const facts = normalizeCommandArguments(commandArgs, options.cwd ?? process.cwd(), options.repoRoot);
  if (facts.commandEnvironment) options = { ...options, env: { ...(options.env ?? process.env), ...facts.commandEnvironment } };
  if (facts.executorContext || (['node', 'nodejs'].includes(facts.command)
    && facts.entryRepositoryPath === 'packages/tests/scripts/run-extended-db-docker.mjs')) {
    return resolvePackageCommandPolicy(commandArgs, options);
  }
  if (facts.binaryContext) {
    const context = facts.binaryContext;
    const cwd = await resolveCommandPackageDirectory(context, options.repoRoot ?? COMMAND_REPO_ROOT);
    return resolvePackageCommandPolicy(context.args, { ...options, cwd: cwd ?? context.cwd, packageDir: undefined });
  }
  refuseRawProjectCompiler(facts, options.repoRoot ?? COMMAND_REPO_ROOT);
  const { policy, facts: policyFacts, skipCompilerSetup } = resolveCommandPolicyContext(commandArgs, options);
  await refineCompilerSuiteSelection(policy, policyFacts, options.repoRoot ?? COMMAND_REPO_ROOT, skipCompilerSetup);
  if (policy.kind === 'typecheck' && policy.compilerLeaf === '1' && policy.heavyClass === 'compilation-ui') {
    // The compiler owner selects tsrs/Microsoft, including inherited config and
    // overrides. Both outer command admission and the leaf consume its result.
    const { selectTypeScriptCompiler } = await import('../../../../../scripts/workspaces/resolveTypeScriptCliInvocation.mjs');
    policy.heavyClass = selectTypeScriptCompiler({ args: facts.entryArguments,
      workspaceDir: resolve(options.repoRoot ?? COMMAND_REPO_ROOT, options.packageDir ?? options.cwd ?? '.'),
      repoRoot: options.repoRoot ?? COMMAND_REPO_ROOT, env: options.env, admissionClass: policy.heavyClass,
    }).admissionClass;
  }
  if (policy.kind !== 'typecheck' || policy.component !== 'apps/cli'
    || facts.entry !== 'runTypeScriptCli.mjs') return policy;
  const projects = [];
  for (let index = 0; index < commandArgs.length; index++) {
    const arg = commandArgs[index];
    const project = arg === '-p' || arg === '--project' ? commandArgs[++index]
      : arg.startsWith('--project=') ? arg.slice('--project='.length)
      : arg.startsWith('-p') ? arg.slice(2) : null;
    if (project && !project.startsWith('-')) projects.push({ project });
  }
  if (!projects.length) return policy;
  const { readReferencedUiTypecheckProjects } = await import('../../../../../scripts/workspaces/deriveTypecheckProjects.mjs');
  for (const project of readReferencedUiTypecheckProjects(projects, options.cwd ?? process.cwd())) {
    const producer = resolveRemoteCommandPolicy(['node', 'scripts/workspaces/runTypeScriptCli.mjs', '--project', project], options);
    if (resolveHeavyweightMemoryFloorKiB(producer.heavyClass) > resolveHeavyweightMemoryFloorKiB(policy.heavyClass)) {
      policy.heavyClass = producer.heavyClass;
    }
  }
  return policy;
}

/** Package manifests own workspace aliases and lifecycle expansion. Resolve
 * the selected package before deriving preparation and payload admission. */
export async function resolvePackageCommandPolicy(commandArgs, options = {}) {
  const facts = normalizeCommandArguments(commandArgs, options.cwd ?? process.cwd(), options.repoRoot);
  if (facts.commandEnvironment) options = { ...options, env: { ...(options.env ?? process.env), ...facts.commandEnvironment } };
  if (facts.executorContext) {
    const { args, cwd, admissionClass } = facts.executorContext;
    const outer = resolveRemoteCommandPolicy(commandArgs, options);
    const child = await resolvePackageCommandPolicy(args, { ...options, cwd, packageDir: undefined });
    return { ...child,
      workerTool: outer.workerTool,
      workerArguments: outer.workerArguments,
      heavyClass: admissionClass === null ? child.heavyClass || outer.heavyClass : outer.heavyClass,
      ...(child.placementHeavyClass ? { placementHeavyClass: largestHeavyweightClass(child.placementHeavyClass, outer.heavyClass) } : {}),
      validation: outer.validation === '1' ? '1' : child.validation,
      workspaceSync: outer.workspaceSync,
      commandClass: child.commandClass === 'unclassified' ? outer.commandClass : child.commandClass,
      requiredTools: [...new Set([...outer.requiredTools.split(/\s+/u), ...child.requiredTools.split(/\s+/u)].filter(Boolean))].join(' '),
    };
  }
  if (['sh', 'bash'].includes(facts.command)) {
    const repoRoot = options.repoRoot ?? COMMAND_REPO_ROOT;
    const cwd = options.cwd ?? process.cwd();
    const inline = commandArgs.length > 3 && commandArgs[1] === '-c';
    const commands = await readShellCommandLines(inline ? commandArgs.slice(0, 3) : commandArgs, { repoRoot, cwd });
    for (const args of commands) {
      refuseRawProjectCompiler(normalizeCommandArguments(args, cwd, repoRoot), repoRoot);
    }
    // Pinned UI journeys stage a source revision and overlay through shell
    // positional arguments. Recognize the literal final runner, including
    // expanded runner options, without rewriting the shell or its arguments.
    const runner = commands.at(-1);
    if (inline && /^pnpm --dir packages\/tests run test:ui:e2e(?:\s|$)/u.test(commandArgs[2].trimEnd().split('\n').at(-1)?.trimStart())
      && runner?.slice(0, 5).join(' ') === 'pnpm --dir packages/tests run test:ui:e2e') {
      const child = await resolvePackageCommandPolicy(runner, { ...options, repoRoot, cwd: repoRoot, packageDir: undefined });
      if (child.browserRunner === '1' && child.kind === 'source-test') return child;
    }
  }
  if (['node', 'nodejs'].includes(facts.command)
    && facts.entryRepositoryPath === 'packages/tests/scripts/run-extended-db-docker.mjs') {
    const policy = resolveRemoteCommandPolicy(commandArgs, options);
    const { parseArgs } = await import('../../../../../packages/tests/scripts/run-extended-db-docker.mjs');
    const { buildDatabaseUrlForContainer, buildExtendedDbCommandPlan } = await import('../../../../../packages/tests/scripts/extended-db-docker.plan.mjs');
    let steps;
    try {
      const parsed = parseArgs(['node', facts.entry, ...facts.entryArguments]);
      if (!parsed.help) steps = buildExtendedDbCommandPlan({ db: parsed.db, mode: parsed.mode,
        contractFile: parsed['contract-file'], contractWorkspace: parsed['contract-workspace'],
        e2eFile: parsed['e2e-file'], databaseUrl: buildDatabaseUrlForContainer({ db: parsed.db, host: 'localhost', port: 1 }),
        env: options.env ?? process.env });
    } catch {
      // The harness owns invalid arguments and help, neither of which starts work.
    }
    if (!steps) return { ...policy, validation: '0', bootstrap: '0', heavyClass: '' };
    const repoRoot = options.repoRoot ?? COMMAND_REPO_ROOT;
    const sessionPreparation = steps.some(step => step.kind === 'e2e' || step.kind === 'ui')
      ? cliSessionTestPreparation(repoRoot, policy.requiredTools) : {};
    const requiredTools = new Set((sessionPreparation.requiredTools ?? policy.requiredTools).split(/\s+/u).filter(Boolean));
    let nestedWorkspaceCustody = false;
    // Reserve the coordinator's existing graph once and carry the contract
    // command's publication lock for the public command it launches.
    for (const step of steps) {
      const child = await resolvePackageCommandPolicy([step.command, ...step.args], {
        // Generated schemas are preparation inputs on this disposable worker,
        // just as they are for other validation graphs. Git authority remains.
        ...options, repoRoot, cwd: repoRoot, packageDir: undefined, preparingValidation: true,
        env: { ...(options.env ?? process.env), ...step.env },
      });
      policy.heavyClass = largestHeavyweightClass(policy.heavyClass, child.heavyClass, child.placementHeavyClass);
      if (step.kind === 'contract' && child.workspaceLock) {
        policy.workspaceLock = child.workspaceLock;
        nestedWorkspaceCustody = true;
      }
      for (const tool of child.requiredTools.split(/\s+/u).filter(Boolean)) requiredTools.add(tool);
      if (child.placement === 'primary-only') {
        policy.placement = child.placement;
        policy.commandClass = child.commandClass;
      }
    }
    // Every runnable plan loads Server sources, through migrations, fixtures,
    // or the Session harness, even when submitted from the repository root.
    return { ...policy, ...sessionPreparation, kind: 'source-test', serverSource: true, selfPublisher: '0',
      localCompile: HEAVYWEIGHT_COMPILE_CLASSES.includes(policy.heavyClass) ? '1' : '0',
      ...(nestedWorkspaceCustody ? { nestedWorkspaceCustody: true } : {}),
      requiredTools: [...requiredTools].join(' ') };
  }
  // A static `cd … && <payload>` retains the payload's preparation and
  // admission. Keep the shell argv intact when dispatching it.
  if (['sh', 'bash'].includes(facts.command) && commandArgs.length === 3 && /^-[a-z]*c[a-z]*$/u.test(commandArgs[1])) {
    const payload = staticDirectoryCommand(workspaceBuildSequence(commandArgs[2]), options);
    if (payload) {
      const child = await resolvePackageCommandPolicy(payload.args, { ...options, repoRoot: payload.repoRoot, cwd: payload.cwd });
      if (child.commandClass !== 'unclassified') return { ...child, workerTool: '', workerArguments: '0' };
    }
  }
  // Reuse manifest sequence parsing for direct shell chains. Public phases
  // retain their admission across preparation and foreign-lease waits.
  if (['sh', 'bash'].includes(commandBasename(commandArgs[0] ?? ''))
    && commandArgs.length === 3 && /^-[a-z]*c[a-z]*$/u.test(commandArgs[1])) {
    const sequence = workspaceBuildSequence(commandArgs[2]);
    const commands = sequence?.commands;
    const supported = commands?.every(isDirectShellCommand);
    if (supported) {
      const policy = resolveRemoteCommandPolicy(commandArgs, options);
      const requiredTools = new Set(policy.requiredTools.split(/\s+/u).filter(Boolean));
      let phasesOwnAdmission = true;
      let hasPublisher = false;
      let placementHeavyClass = '';
      const phases = [];
      const childPolicies = [];
      for (const args of commands) {
        const child = await resolvePackageCommandPolicy(args, options);
        childPolicies.push(child);
        placementHeavyClass = largestHeavyweightClass(placementHeavyClass, child.placementHeavyClass, child.heavyClass);
        for (const tool of child.requiredTools.split(/\s+/u).filter(Boolean)) requiredTools.add(tool);
        const needsAdmission = child.heavyClass && child.selfPublisher !== '1' && child.compilerLeaf !== '1'
          && !(child.kind === 'typecheck' && await resolvePackageCommandManifest(args, options));
        if (needsAdmission) phasesOwnAdmission = false;
        if (child.selfPublisher === '1') hasPublisher = true;
        phases.push(needsAdmission);
        if (child.heavyClass && (!policy.heavyClass
          || resolveHeavyweightMemoryFloorKiB(child.heavyClass) > resolveHeavyweightMemoryFloorKiB(policy.heavyClass))) {
          policy.heavyClass = child.heavyClass;
        }
        if (child.placement === 'primary-only') {
          policy.placement = child.placement;
          policy.commandClass = child.commandClass;
          policy.generator = child.generator;
        }
      }
      const coordinatesWorkspaceBuild = childPolicies.some(child => child.commandClass === 'workspace-build-coordinator');
      if ((hasPublisher && !phasesOwnAdmission) || coordinatesWorkspaceBuild) {
        // A producer cannot inherit the later consumer's reservation. Keep
        // the shell's ordered phases, but admit each unowned heavy payload
        // at its actual execution point using the existing same-worker
        // execution owner, including its preparation and workspace locks.
        // Relative paths survive dispatch to a different worker repo root.
        const repoRoot = options.repoRoot ?? COMMAND_REPO_ROOT;
        const launcher = './' + posix.join(relative(resolve(options.cwd ?? process.cwd()), repoRoot).replaceAll('\\', '/'),
          'apps/stack/bin/hstack-exec');
        policy.admissionScript = phases.map((needsAdmission, index) => {
          // A workspace coordinator must remain on the controller, while
          // independent finite consumers retain their normal AUTO placement.
          const dispatchReader = coordinatesWorkspaceBuild && childPolicies[index].placement !== 'primary-only'
            && Boolean(childPolicies[index].heavyClass || childPolicies[index].placementHeavyClass);
          const prefix = dispatchReader
            ? ['/bin/sh', launcher, '--'].map(posixQuote).join(' ') + ' '
            : needsAdmission ? ['/bin/sh', launcher, '--local', '--local-reason=continues an already placed shell batch', '--'].map(posixQuote).join(' ') + ' ' : '';
          // Preserve the caller's shell quoting and native argument expansion.
          return (index ? ` ${sequence.operators[index - 1]} ` : '') + prefix + sequence.sources[index];
        }).join('');
        phasesOwnAdmission = true;
      }
      if (policy.heavyClass) policy.selfPublisher = phasesOwnAdmission ? '1' : '0';
      if (placementHeavyClass && placementHeavyClass !== policy.heavyClass) policy.placementHeavyClass = placementHeavyClass;
      policy.requiredTools = [...requiredTools].join(' ');
      if (await shellBatchRunsTests(commandArgs, options)) policy.testRunner = '1';
      return policy;
    }
  }
  const manifest = await resolvePackageCommandManifest(commandArgs, options);
  const resolved = manifest ? await resolveWorkspacePackageScriptPolicy({ ...options, ...manifest, cwd: manifest.packageDir }) : null;
  // A recognized test runner supplies the script's actual preparation facts.
  // Other scripts retain their enclosing phase/admission policy, including
  // light generators, composite/opaque scripts and lifecycle hooks.
  const resolvedPayload = resolved?.payloadPolicy;
  const policy = resolvedPayload?.runnerKnown === '1' || resolvedPayload?.nestedWorkspaceCustody ? resolvedPayload : await resolveComposedCommandPolicy(commandArgs, { ...options,
    ...(manifest ? { packageDir: manifest.packageDir } : {}) });
  const requiredTools = new Set(policy.requiredTools.split(/\s+/u).filter(Boolean));
  let selfPublisher = policy.selfPublisher;
  let heavyClass = policy.heavyClass;
  let placementHeavyClass = policy.placementHeavyClass;
  if (resolved) {
    if (resolved.placement === 'primary-only') {
      policy.placement = resolved.placement;
      policy.commandClass = resolved.commandClass;
      if (resolved.commandClass === 'tracked-source-writer') policy.generator = '1';
    }
    if (resolved.commandClass === 'workspace-build-coordinator' && !resolved.admissionClass) {
      // A public alias of the coordinator owns dispatch, not a local payload.
      Object.assign(policy, { bootstrap: '0', validation: '0', localCompile: '0' });
    }
    for (const tool of resolved.requiredTools.split(/\s+/u).filter(Boolean)) requiredTools.add(tool);
    if (resolved.selfPublisher) selfPublisher = '1';
    placementHeavyClass = largestHeavyweightClass(placementHeavyClass, resolved.placementHeavyClass);
    const requiredClass = resolved.selfPublisher || policy.kind === 'typecheck' ? resolved.admissionClass : resolved.knownAdmissionClass;
    if (resolved.selfPublisher || (policy.kind === 'typecheck' && requiredClass) || (requiredClass && (!heavyClass
      || (heavyClass === 'validation' && requiredClass === 'focused-validation')
      || resolveHeavyweightMemoryFloorKiB(requiredClass) > resolveHeavyweightMemoryFloorKiB(heavyClass)))) {
      heavyClass = requiredClass;
    }
  }
  if (policy.selfPublisher === '1' && normalizeCommandArguments(commandArgs, options.cwd, options.repoRoot).entry === 'bundleWorkspaceDeps.mjs') {
    const cwd = options.cwd ?? process.cwd();
    const packageJson = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'));
    const scriptName = commandArgs.find(arg => arg.startsWith('--run-script='))?.slice('--run-script='.length);
    const resolved = await resolveWorkspacePackageScriptPolicy({ ...options, cwd, packageJson, scriptName });
    if (resolved.placement === 'primary-only') {
      policy.placement = resolved.placement;
      policy.commandClass = resolved.commandClass;
      if (resolved.commandClass === 'tracked-source-writer') policy.generator = '1';
    }
    for (const tool of resolved.requiredTools.split(/\s+/u).filter(Boolean)) requiredTools.add(tool);
    selfPublisher = '1';
    placementHeavyClass = largestHeavyweightClass(placementHeavyClass, resolved.placementHeavyClass);
    heavyClass = resolved.admissionClass || 'compilation';
  }
  const result = { ...policy, selfPublisher, heavyClass, requiredTools: [...requiredTools].join(' '),
    ...(resolved?.preparesUiBrowserBundles ? { uiAssetPreparation: 'payload-bundles' } : {}) };
  if (await shellBatchRunsTests(commandArgs, options)) result.testRunner = '1';
  placementHeavyClass = largestHeavyweightClass(placementHeavyClass,
    await resolveShellPrefixPlacementClass(commandArgs, options), await resolveRemoteValidationPlacementClass(result, {
    repoRoot: options.repoRoot ?? COMMAND_REPO_ROOT, env: options.env,
  }), heavyClass);
  if (placementHeavyClass && placementHeavyClass !== heavyClass) result.placementHeavyClass = placementHeavyClass;
  return result;
}

export async function resolveCommandPublisherPolicy(commandArgs, options = {}) {
  const { selfPublisher, heavyClass, requiredTools } = await resolvePackageCommandPolicy(commandArgs, options);
  return { selfPublisher, heavyClass, requiredTools };
}
export function classifyRemoteCommand(commandArgs, options = {}) {
  const policy = resolveRemoteCommandPolicy(commandArgs, options);
  return { placement: policy.placement, commandClass: policy.commandClass, requiresDependencyBootstrap: policy.bootstrap === '1' };
}
export function resolveRemoteValidationComponentRelativeDir(commandArgs, options = {}) {
  return resolveRemoteCommandPolicy(commandArgs, options).component;
}
export function requiresRemoteWorkspacePreparation(commandArgs, options = {}) {
  return classifyRemoteCommand(commandArgs, options).commandClass === 'targeted-validation';
}
export function resolveRemoteValidationKind(commandArgs, options = {}) {
  return resolveRemoteCommandPolicy(commandArgs, options).kind;
}
export function requiresRemoteDependencyBootstrap(commandArgs, options = {}) {
  return classifyRemoteCommand(commandArgs, options).requiresDependencyBootstrap;
}
function renderShellCommandRules(rules) {
  return rules.map(({ when, set }) => {
    const conditions = Object.entries(when).map(([key, values]) => (
      '{ ' + values.map(value => '[ "$policy_' + key + '" = ' + posixQuote(value) + ' ]').join(' || ') + '; }'
    )).join(' && ');
    return '  if ' + conditions + '; then\n' + Object.entries(set).map(([key, value]) => '    policy_' + key + '=' + posixQuote(value)).join('\n') + '\n  fi';
  }).join('\n');
}
function renderNativeCpuPolicy() {
  return [
    'heavyweight_cpu_cores() {',
    '  case "$1" in',
    ...Object.keys(HEAVYWEIGHT_COMMAND_RESOURCES).map(name => {
      const cost = resolveColdAdmissionCpuCost(name);
      const value = usesElasticAdmissionWorkers(name) ? `\${3:-${cost}}` : cost;
      return `    ${name}) heavyweight_cpu_cost=${value} ;;`;
    }),
    `    *) heavyweight_cpu_cost=${resolveColdAdmissionCpuCost(undefined)} ;;`,
    '  esac',
    '  if [ "$heavyweight_cpu_cost" -gt "$2" ]; then heavyweight_cpu_cost=$2; fi',
    '  printf \'%s\' "$heavyweight_cpu_cost"',
    '}',
  ];
}

export function renderNativeCommandPolicy() {
  const [serialSegment, parallelSegment] = EXPORT_MEMORY_SEGMENTS.map(segment =>
    `b=${segment.baseNumerator}; n=${segment.numerator}; d=${segment.denominator}`);
  return [
    '# Generated by native_execution_projection.mjs --write-command-policy.',
    '# Rule authority: remote_commands.mjs. Do not edit this projection.',
    `payload_ssh_server_alive_interval=${PAYLOAD_SSH_SERVER_ALIVE.intervalSeconds}`,
    `payload_ssh_server_alive_count_max=${PAYLOAD_SSH_SERVER_ALIVE.countMax}`,
    ...Object.entries(COMMAND_ENVIRONMENT).map(([kind, names]) => `command_${kind}_environment_names=${posixQuote(names.join(' '))}`),
    `controller_coalescing_environment_names=${posixQuote([...new Set(Object.values(COMMAND_ENVIRONMENT).flat())].sort().join(' '))}`,
    // Placement can skip a worker, unlike authoritative dispatch. Divide the
    // existing 15-second burst window across the two read-only SSH connection
    // attempts, using OpenSSH's integral-second unit. This is independent of
    // configured cache reuse; it must not shorten exact or payload connections.
    `placement_probe_connect_timeout_seconds() { printf '%s' '${Math.max(1, Math.floor(DEFAULT_LOAD_PROBE_TTL_MS / 2 / 1000))}'; }`,
    `host_memory_emergency_kib=${HOST_MEMORY_EMERGENCY_KIB}`,
    ...renderNativeCpuPolicy(),
    `heavyweight_focused_test_class() { case "$1" in ${FOCUSED_TEST_ADMISSION_CLASSES.join('|')}) return 0 ;; *) return 1 ;; esac; }`,
    'heavyweight_memory_floor_kib() {',
    '  case "$1" in',
    ...Object.keys(HEAVYWEIGHT_COMMAND_RESOURCES).map(name => `    ${name}) heavyweight_policy_floor=${posixQuote(String(resolveHeavyweightMemoryFloorKiB(name)))} ;;`),
    // Historical dispatch labels are validation, while unrecognized resource
    // classes must not silently acquire a smaller compilation envelope.
    ...LEGACY_VALIDATION_ADMISSION_CLASSES.map(name => `    ${name}) heavyweight_policy_floor=${posixQuote(String(resolveHeavyweightMemoryFloorKiB('validation')))} ;;`),
    `    *) heavyweight_policy_floor=${posixQuote(String(resolveHeavyweightMemoryFloorKiB()))} ;;`,
    '  esac',
    '  if [ "$1" = source-web-export ]; then',
    '    case "${3-}" in \'\'|*[!0-9]*|0) ;;',
    `      *) heavyweight_policy_floor=$(awk -v threads="$3" 'BEGIN { if(threads<=${EXPORT_MEMORY.intermediateThreads}) {${serialSegment}} else {${parallelSegment}}; total=b+n*threads; unit=d*${EXPORT_MEMORY.gibKiB}; printf "%.0f", (int(total/unit)+(total%unit>0))*${EXPORT_MEMORY.gibKiB} }') ;;`,
    '    esac',
    '  fi',
    '  printf \'%s\' "$heavyweight_policy_floor"', '}',
    'source_web_export_workers_for_memory_kib() {',
    `  awk -v cpu="$1" -v memory="$2" 'BEGIN { memory=int(memory/${EXPORT_MEMORY.gibKiB})*${EXPORT_MEMORY.gibKiB}; if(memory<=${EXPORT_MEMORY.intermediateKiB}) {${serialSegment}} else {${parallelSegment}}; workers=int((memory*d-b)/n); if(workers<1) workers=1; if(workers>cpu) workers=cpu; printf "%.0f", workers }'`,
    '}',
    'native_command_policy_base() {',
    ...Object.entries(DEFAULT_COMMAND_POLICY).map(([key, value]) => '  policy_' + key + '=' + posixQuote(value)),
    renderShellCommandRules(COMMAND_RULES), '}',
    'native_command_policy_finish() {', renderShellCommandRules(FINAL_COMMAND_RULES), '}',
    'native_package_manager() { case "$1" in ' + REMOTE_COMMAND_CLASSIFICATION.packageManagerCommands.join('|') + ') return 0 ;; *) return 1 ;; esac; }',
    NATIVE_COMMAND_NORMALIZATION,
  ].join('\n');
}

const NATIVE_COMMAND_NORMALIZATION = `
# Extract argv facts only; dispatch decisions come from the table above.
native_normalize_path() {
  native_path=$1
  while :; do case "$native_path" in *\\\\*) native_path="\${native_path%%\\\\*}/\${native_path#*\\\\}" ;; *) break ;; esac; done
  native_result=; native_absolute=
  case "$native_path" in /*) native_absolute=/ ;; esac
  while [ -n "$native_path" ]; do
    native_segment=\${native_path%%/*}
    if [ "$native_path" = "$native_segment" ]; then native_path=; else native_path=\${native_path#*/}; fi
    case "$native_segment" in
      ''|.) ;;
      ..) case "$native_result" in '') native_result=.. ;; ..|../*) native_result="$native_result/.." ;; */*) native_result=\${native_result%/*} ;; *) native_result= ;; esac ;;
      *) if [ -z "$native_result" ]; then native_result=$native_segment; else native_result="$native_result/$native_segment"; fi ;;
    esac
  done
  native_result="$native_absolute$native_result"
  [ -n "$native_result" ] || native_result=.
}
native_command_basename() {
  native_basename=$1
  while :; do case "$native_basename" in *\\\\*) native_basename="\${native_basename%%\\\\*}/\${native_basename#*\\\\}" ;; *) break ;; esac; done
  native_basename=\${native_basename##*/}
}
native_node_entry() {
  native_node_prefix_count=$#
  shift
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --experimental-strip-types) policy_stripTypes=1; shift ;;
      ${NODE_PRELOAD_OPTIONS.join('|')}) shift; [ "$#" -eq 0 ] || shift ;;
      ${NODE_PRELOAD_OPTIONS.map(option => `${option}=*`).join('|')}|-r?*) shift ;;
      --max-old-space-size=*|--max_old_space_size=*) shift ;;
      --max-old-space-size|--max_old_space_size) shift; [ "$#" -eq 0 ] || shift ;;
      --conditions|-C) shift; if [ "$#" -gt 0 ]; then [ "$1" != happier-source ] || policy_sourceCondition=1; shift; fi ;;
      --conditions=happier-source) policy_sourceCondition=1; shift ;;
      --conditions=*) shift ;;
      *) break ;;
    esac
  done
  native_node_prefix_count=$((native_node_prefix_count - $#))
  native_entry_path=\${1-}
  native_node_verb=\${2-}
  native_command_basename "$native_entry_path"; policy_entry=$native_basename
}
native_compiler_project_directory() {
  native_normalize_path "$1"
  case "$native_result" in *.json) case "$native_result" in */*) native_result=\${native_result%/*} ;; *) native_result=. ;; esac ;; esac
  case "$native_result" in node_modules/.cache/tsc) native_result=. ;; */node_modules/.cache/tsc) native_result=\${native_result%/node_modules/.cache/tsc} ;; esac
}
native_record_project_scope() {
  native_project_count=$((native_project_count + 1))
  native_normalize_path "$native_project"; native_scope=$native_result
  native_project_path=$native_result
  case "$native_project_path" in *.json) ;; *) native_project_path="$native_project_path/tsconfig.json" ;; esac
  case "$native_project_path" in /*) ;; *) native_normalize_path "$policy_component/$native_project_path"; native_project_path=$native_result ;; esac
  case "$native_project_path" in "$repo_root"/*) native_project_path=\${native_project_path#"$repo_root"/} ;; esac
  policy_projectPaths="$policy_projectPaths
$native_project_path"
  native_compiler_project_directory "$native_project"; native_scope=$native_result
  case "$native_scope" in /*) ;; *) native_normalize_path "$policy_component/$native_scope"; native_scope=$native_result ;; esac
  case "$native_scope" in "$repo_root"/*) native_scope=\${native_scope#"$repo_root"/} ;; esac
  if [ -z "$native_project_scope" ]; then native_project_scope=$native_scope
  elif [ "$native_project_scope" != "$native_scope" ]; then policy_mixedProjects=1; fi
}
native_resolve_admission_payload() {
  shift 2
  resolve_native_command_policy "$@"
}
native_resolve_binary_payload() {
  shift 2
  resolve_native_command_policy "$@"
}
native_try_admission_payload() {
  shift
  native_wrapper_class=
  native_wrapper_tools=
  if [ "\${1-}" = --heavyweight-admission ]; then native_wrapper_class=validation; shift; fi
  case "\${1-}" in --script=*) set -- -- "$@" ;; esac
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --class=*) [ -n "$native_wrapper_class" ] || return 1; native_wrapper_class=\${1#--class=} ;;
      --required-tools=*)
        [ -n "$native_wrapper_class" ] || return 1
        native_wrapper_tools=\${1#--required-tools=}
        [ -n "$native_wrapper_tools" ] || { native_required_tools_error; return 64; }
        ;;
      ${ADMISSION_METADATA_PREFIXES.map(prefix => `${prefix}*`).join('|')}|${ADMISSION_FLAGS.join('|')})
        [ -n "$native_wrapper_class" ] || return 1 ;;
      --)
        shift
        [ "$#" -gt 0 ] || return 1
        # Positional custody preserves declarations through nested expansion.
        set -- "$native_wrapper_class" "$native_wrapper_tools" "$@"
        native_resolve_admission_payload "$@" || return $?
        if [ -n "$1" ] || [ -z "$policy_heavyClass" ]; then
          policy_admissionWrapper=1
          policy_admissionClass=\${1:-validation}
          policy_validation=1
          policy_workspaceSync=1
          policy_localCompile=0
          policy_compilerSuite=0
          native_command_policy_finish || return 2
        fi
        if [ -n "$2" ]; then native_add_required_tools "$2" || return $?; fi
        if [ "$policy_workerTool" = rg ]; then
          native_add_required_tools rg || return $?
          policy_workerTool=
        fi
        return 0
        ;;
      *) return 1 ;;
    esac
    shift
  done
  return 1
}
native_required_tools_error() {
  printf '%s\\n' '[command-policy] HSTACK_COMMAND_REQUIREMENTS_INVALID: --required-tools must list executable names separated by commas (for example --required-tools=docker,go)' >&2
}
native_add_required_tools() {
  native_declared_remaining=$1
  while :; do
    native_declared_tool=\${native_declared_remaining%%,*}
    case "$native_declared_tool" in ''|[!A-Za-z0-9]*|*[!A-Za-z0-9._-]*) native_required_tools_error; return 64 ;; esac
    case " $policy_requiredTools " in *" $native_declared_tool "*) ;; *) policy_requiredTools="\${policy_requiredTools:+$policy_requiredTools }$native_declared_tool" ;; esac
    case "$native_declared_remaining" in *,*) native_declared_remaining=\${native_declared_remaining#*,} ;; *) break ;; esac
  done
}
resolve_native_command_policy() {
  native_test_policy_resolved=0
  native_resolve_command_policy_arguments "$@" || return $?
  # Recursive argv normalization already resolved the actual payload. Reuse
  # its metadata child rather than parsing a package-manager alias twice.
  [ "$native_test_policy_resolved" = 0 ] || return 0
  if { [ "$policy_nativeTest" = 1 ] || [ "$policy_workerTool" = vitest ] \\
    || { [ "$policy_component" = packages/tests ] && [ "$policy_browserRunner" = 1 ]; } \\
    || { [ "$policy_compilerLeaf" = 1 ] && [ -z "$policy_project" ]; }; } && [ "$policy_generatorCheck" = 0 ] && [ "$policy_admissionWrapper" = 0 ]; then
    native_policy_request_cwd=$invoked_cwd
    if [ "\${explicit_relative_cwd_set-0}" = 1 ]; then
      case "$explicit_relative_cwd" in
        /*) native_policy_request_cwd=$explicit_relative_cwd ;;
        *) native_policy_request_cwd=$repo_root/$explicit_relative_cwd ;;
      esac
    fi
    native_payload_policy=$(
      eval "\${explicit_remote_environment-}"
      node "\${projection_command_policy:-$repo_root/apps/stack/scripts/utils/dev_targets/remote_commands.mjs}" --output-fd=3 --package-policy "$repo_root" "$native_policy_request_cwd" "$@" 3>&1 1>&2
    ) || return $?
    eval "$native_payload_policy"
    native_test_policy_resolved=1
  fi
}
native_resolve_command_policy_arguments() {
  [ "\${1-}" = -- ] && shift
  case "\${1-}" in --script=*) native_script=\${1#--script=}; shift; [ "\${1-}" = -- ] && shift; set -- pnpm run --silent "$native_script" "$@" ;; esac
  native_command_basename "\${1-}"; policy_command=$native_basename
  if [ "$policy_command" = env ]; then
    shift
    while [ "$#" -gt 0 ]; do
      case "$1" in
        *=*)
          native_environment_name=\${1%%=*}
          case "$native_environment_name" in ''|[!A-Za-z_]*|*[!A-Za-z0-9_]*) break ;; esac
          shift ;;
        *) break ;;
      esac
    done
    case "\${1-}" in ''|-*) ;; *) native_resolve_command_policy_arguments "$@"; return $? ;; esac
    # Unsupported env options retain conservative classification.
    set -- env "$@"
  fi
  if [ "$policy_command" = hstack-exec ]; then
    if native_try_admission_payload "$@"; then return
    else
      native_wrapper_status=$?
      [ "$native_wrapper_status" -eq 1 ] || return "$native_wrapper_status"
    fi
    # An unsupported payload retains the original wrapper's policy.
    native_command_basename "\${1-}"; policy_command=$native_basename
  fi
  # Shell command policy inspects the script separately. Keep its body and
  # positional arguments out of native runner option and path classification.
  case "$policy_command" in sh|bash) set -- "$1" "\${2-}" ;; esac
  native_command_basename "\${2-}"; policy_entry=$native_basename
  policy_script=; policy_hasScript=0; policy_managerNode=0; policy_stripTypes=0; policy_sourceCondition=0; policy_workspace=
  native_manager_cwd=; native_project=; policy_mode=write
  policy_nativeTest=0; policy_config=vitest.config.ts; policy_resolverOverride=0
  policy_nativeLoader=0
  policy_project=; policy_projectPaths=; policy_workerRequest=0; policy_singleRootNoEmit=0
  policy_noCheck=0
  policy_compile=0; native_compile_options=1
  policy_write=0; policy_readOnly=0; policy_report=0; policy_formatterCheck=0
  policy_declarations=0; policy_runScript=0
  policy_dependencyInputWriter=0; native_lockfile_only=0; native_lockfile_options=1
  policy_admissionClass=
  policy_admissionWrapper=0
  policy_hostObservation=0
  if [ "$policy_command" = hstack-exec ] && [ "$#" -eq 2 ] && [ "\${2-}" = --heavyweight-memory-sample ]; then
    policy_hostObservation=1
  elif { [ "$policy_command" = node ] || [ "$policy_command" = nodejs ]; } && [ "$#" -eq 3 ] && [ "\${2-}" = -e ]; then
    case "\${3-}" in ${Object.values(HOST_OBSERVATION_PROGRAMS).map(posixQuote).join('|')}) policy_hostObservation=1 ;; esac
  elif { [ "$policy_command" = node ] || [ "$policy_command" = nodejs ]; } && [ "$#" -eq 3 ]; then
    case "\${2#./}" in ${posixQuote(HOST_ADMISSION_OBSERVATION.entry)})
      case "\${3-}" in ${HOST_ADMISSION_OBSERVATION.flags.map(posixQuote).join('|')}) policy_hostObservation=1 ;; esac ;;
    esac
  fi
  if [ "$policy_command" = hstack-exec ] && [ "\${2-}" = --heavyweight-admission ]; then
    policy_admissionWrapper=1
    policy_admissionClass=validation
    for native_arg in "$@"; do
      case "$native_arg" in --) break ;; --class=*) policy_admissionClass=\${native_arg#--class=} ;; esac
    done
  fi
  native_cwd=\${invoked_cwd#"$repo_root"}
  native_cwd=\${native_cwd#/}
  [ "\${explicit_relative_cwd_set-0}" = 1 ] && native_cwd=$explicit_relative_cwd
  native_normalize_path "$native_cwd"; policy_component=$native_result
  policy_stackScope=0
  case "$policy_component" in apps/stack|apps/stack/*) policy_stackScope=1 ;; esac
  native_entry_path=\${2-}
  native_node_prefix_count=0; native_node_verb=
  case "$policy_command" in
    node|nodejs) native_node_entry "$@" ;;
    *) if [ "\${2-}" = --experimental-strip-types ]; then policy_stripTypes=1; native_entry_path=\${3-}; native_command_basename "$native_entry_path"; policy_entry=$native_basename; fi ;;
  esac
  if [ "$policy_entry" = runTsx.mjs ]; then
    for native_arg in "$@"; do
      case "$native_arg" in *.ts|*.tsx) native_entry_path=$native_arg; native_command_basename "$native_entry_path"; policy_entry=$native_basename; break ;; esac
    done
  fi
  if [ "$policy_command" = go ]; then
    native_go_directory=.; native_go_pending=
    for native_arg in "$@"; do
      case "$native_go_pending" in
        directory) native_go_directory=$native_arg; native_go_pending=; continue ;;
        entry)
          case "$native_go_directory" in /*) native_go_base=$native_go_directory ;; *) native_go_base="$repo_root/$policy_component/$native_go_directory" ;; esac
          case "$native_arg" in /*) native_entry_path=$native_arg ;; *) native_entry_path="$native_go_base/$native_arg" ;; esac
          native_command_basename "$native_entry_path"; policy_entry=$native_basename; break ;;
      esac
      case "$native_arg" in -C) native_go_pending=directory ;; run) native_go_pending=entry ;; esac
    done
  fi
  native_normalize_path "$native_entry_path"; policy_entryPath=$native_result
  case "$policy_entryPath" in "$repo_root"/*) policy_entryPath=\${policy_entryPath#"$repo_root"/} ;; esac
  native_normalize_path "$native_entry_path"; policy_entryRepositoryPath=$native_result
  case "$policy_entryRepositoryPath" in /*) ;; *) native_normalize_path "$policy_component/$policy_entryRepositoryPath"; policy_entryRepositoryPath=$native_result ;; esac
  case "$policy_entryRepositoryPath" in "$repo_root"/*) policy_entryRepositoryPath=\${policy_entryRepositoryPath#"$repo_root"/} ;; esac
  native_pending=; native_project_scope=; policy_mixedProjects=0; native_project_count=0
  for native_arg in "$@"; do
    if [ "$native_compile_options" = 1 ]; then
      case "$native_arg" in --) native_compile_options=0 ;; --compile) policy_compile=1 ;; esac
    fi
    if [ "$native_lockfile_options" = 1 ]; then
      case "$native_arg" in
        --) native_lockfile_options=0 ;;
        --lockfile-only|--lockfile-only=true) native_lockfile_only=1 ;;
        --no-lockfile-only|--lockfile-only=false) native_lockfile_only=0 ;;
      esac
    fi
    case "$native_arg" in ${REMOTE_COMMAND_CLASSIFICATION.formatterCheckFlags.join('|')}) policy_formatterCheck=1 ;; esac
    case "$native_pending" in
      config) policy_config=$native_arg; native_pending=; continue ;;
      project) native_project=$native_arg; native_record_project_scope; native_pending=; continue ;;
      mode) policy_mode=$native_arg; native_pending=; continue ;;
      noCheck)
        native_pending=
        case "$native_arg" in true) policy_noCheck=1; continue ;; false) policy_noCheck=0; continue ;; esac
        ;;
    esac
    case "$native_arg" in
      --write|--write-command-policy|--write-sync-policy) policy_write=1 ;;
      --check) policy_readOnly=1 ;;
      --report) policy_report=1 ;;
      --test) policy_nativeTest=1 ;;
      --import|--import=*|--require|--require=*|--loader|--loader=*|--experimental-loader|--experimental-loader=*) policy_nativeLoader=1 ;;
      -r*) policy_nativeLoader=1; policy_resolverOverride=1 ;;
      --declarations) policy_declarations=1 ;;
      --run-script=?*) policy_runScript=1 ;;
      --noCheck) policy_noCheck=1; native_pending=noCheck ;;
      --noCheck=true) policy_noCheck=1 ;;
      --noCheck=false) policy_noCheck=0 ;;
      --worker-request=?*) policy_workerRequest=1 ;;
      --config|-c) native_pending=config; policy_config= ;;
      --config=*) policy_config=\${native_arg#--config=} ;;
      -c?*) policy_config=\${native_arg#-c} ;;
      --project|-p) native_pending=project; [ "$native_arg" = --project ] && policy_resolverOverride=1 ;;
      --project=*) native_project=\${native_arg#--project=}; native_record_project_scope; policy_resolverOverride=1 ;;
      -p?*) native_project=\${native_arg#-p}; native_record_project_scope ;;
      --root|--root=*|--workspace|--workspace=*) policy_resolverOverride=1 ;;
      --mode) native_pending=mode ;;
      --mode=*) policy_mode=\${native_arg#--mode=} ;;
    esac
    case "$native_arg" in apps/stack/*|./apps/stack/*|*/apps/stack/*) policy_stackScope=1 ;; esac
  done
  native_normalize_path "$policy_config"; policy_config=$native_result
  policy_project=$native_project
  policy_singleProject=0
  [ "$native_project_count" -ne 1 ] || policy_singleProject=1
  policy_nativeTestPath=; policy_nativeCompilerSuite=0
  native_test_count=0; native_test_component=; native_test_component_mixed=0
  native_test_argument_index=0
  for native_arg in "$@"; do
    native_test_argument_index=$((native_test_argument_index + 1))
    [ "$native_test_argument_index" -gt "$native_node_prefix_count" ] || continue
    case "$native_arg" in -*) continue ;; *.mjs|*.cjs|*.js|*.ts|*.mts|*.cts) ;; *) continue ;; esac
    native_normalize_path "$native_arg"; native_test_path=$native_result
    case "$native_test_path" in "$repo_root"/*) native_test_path=\${native_test_path#"$repo_root"/} ;; *) native_normalize_path "$policy_component/$native_test_path"; native_test_path=$native_result ;; esac
    native_test_count=$((native_test_count + 1))
    policy_nativeTestPath=$native_test_path
    native_parent=\${native_test_path%/*}
    [ "$native_parent" != "$native_test_path" ] || native_parent=.
    case "$native_test_path" in ${REMOTE_COMMAND_CLASSIFICATION.compilerNativeTestFiles.map(posixQuote).join('|')}) policy_nativeCompilerSuite=1 ;; esac
    native_component=
    case "$native_parent" in /*|..|../*) native_parent=. ;; esac
    while [ "$native_parent" != . ]; do
      if [ -f "$repo_root/$native_parent/package.json" ]; then native_component=$native_parent; break; fi
      case "$native_parent" in */*) native_parent=\${native_parent%/*} ;; *) native_parent=. ;; esac
    done
    if [ "$native_test_count" -eq 1 ]; then native_test_component=$native_component
    elif [ "$native_test_component" != "$native_component" ]; then native_test_component_mixed=1; fi
  done
  [ "$native_test_count" -eq 1 ] || policy_nativeTestPath=
  [ "$native_test_component_mixed" -eq 0 ] || native_test_component=
  native_command_basename "\${1-}"; native_manager=$native_basename
  if [ "$native_manager" = corepack ]; then shift; native_command_basename "\${1-}"; native_manager=$native_basename; fi
  case "$native_manager" in pnpm.cmd|pnpm.exe) native_manager=pnpm ;; esac
  if native_package_manager "$native_manager"; then
    [ "$#" -gt 0 ] && shift
    native_manager_binary=0; native_manager_run=0
    [ "$native_manager" != npx ] || native_manager_binary=1
    while [ "$#" -gt 0 ]; do
      case "$1" in
        -s|--silent) shift ;;
        run) if [ "$native_manager_binary" = 1 ]; then break; fi; native_manager_run=1; shift ;;
        exec|dlx|x)
          if [ "$native_manager_run" = 1 ]; then policy_script=$1; break; fi
          [ "$native_manager_binary" != 1 ] || break
          native_manager_binary=1; shift; break ;;
        --cwd|--dir|-C) shift; native_manager_cwd=\${1-.}; [ "$#" -gt 0 ] && shift ;;
        --cwd=*) native_manager_cwd=\${1#--cwd=}; shift ;;
        --dir=*) native_manager_cwd=\${1#--dir=}; shift ;;
        --filter|-F) if [ "$native_manager" = pnpm ]; then shift; policy_workspace=\${1-}; [ "$#" -gt 0 ] && shift; else shift; fi ;;
        --filter=*) if [ "$native_manager" = pnpm ]; then policy_workspace=\${1#--filter=}; fi; shift ;;
        workspace) if [ "$native_manager" = yarn ]; then shift; policy_workspace=\${1-}; [ "$#" -gt 0 ] && shift; else policy_script=$1; break; fi ;;
        -*) shift ;;
        *) if [ "$native_manager_binary" != 1 ]; then policy_script=$1; if [ "$1" = node ]; then policy_managerNode=1; native_node_entry "$@"; fi; fi; break ;;
      esac
    done
    if [ "$native_manager_binary" = 1 ]; then
      case "$native_manager_cwd" in
        /*) native_normalize_path "$native_manager_cwd" ;;
        *) native_normalize_path "$policy_component/$native_manager_cwd" ;;
      esac
      if [ -n "$policy_workspace" ]; then
        # Resolve workspace identity once through the manifest owner, then
        # classify the actual payload at that directory as usual.
        native_result=$(
          eval "\${explicit_remote_environment-}"
          node "\${projection_command_policy:-$repo_root/apps/stack/scripts/utils/dev_targets/remote_commands.mjs}" --output-fd=3 --binary-cwd "$repo_root" "$native_result" pnpm --filter "$policy_workspace" exec "$@" 3>&1 1>&2
        ) || return $?
      fi
      # Positional custody restores caller cwd overrides after recursion.
      set -- "\${explicit_relative_cwd_set-0}" "\${explicit_relative_cwd-}" "$@"
      explicit_relative_cwd_set=1; explicit_relative_cwd=$native_result
      native_resolve_binary_payload "$@"
      native_binary_status=$?
      explicit_relative_cwd_set=$1; explicit_relative_cwd=$2
      return "$native_binary_status"
    fi
  fi
  [ -n "$policy_script" ] && policy_hasScript=1
  if [ "$native_manager" = pnpm ] && [ "$native_manager_run" = 0 ] && [ "$native_lockfile_only" = 1 ]; then
    case "$policy_script" in install|i) policy_dependencyInputWriter=1 ;; esac
  fi
  policy_family=\${policy_script%%:*}
  native_normalize_path "$native_entry_path"; policy_entryPath=$native_result
  case "$policy_entryPath" in "$repo_root"/*) policy_entryPath=\${policy_entryPath#"$repo_root"/} ;; esac
  policy_packageExecutable=; policy_executableVerb="$policy_command:$policy_entry"
  if [ "$policy_command" = node ] || [ "$policy_command" = nodejs ] || [ "$policy_managerNode" = 1 ]; then
    case "$policy_entryPath" in
${Object.entries(NODE_PACKAGE_EXECUTABLES).map(([path, tool]) => `      ${path}|*/${path}) policy_packageExecutable=${tool} ;;`).join('\n')}
    esac
    policy_executableVerb="$policy_packageExecutable:$native_node_verb"
  fi
  native_command_policy_base
  if [ -n "$native_manager_cwd" ]; then
    case "$native_manager_cwd" in /*) native_normalize_path "$native_manager_cwd" ;; *) native_normalize_path "$policy_component/$native_manager_cwd" ;; esac
    policy_component=$native_result
  elif [ "$policy_kind" = typecheck ] && [ -n "$native_project" ]; then
    native_compiler_project_directory "$native_project"; native_project=$native_result
    case "$native_project" in /*) native_normalize_path "$native_project" ;; *) native_normalize_path "$policy_component/$native_project" ;; esac
    policy_component=$native_result
  fi
  case "$policy_component" in "$repo_root"/*) policy_component=\${policy_component#"$repo_root"/} ;; esac
  [ -n "$policy_componentOverride" ] && policy_component=$policy_componentOverride
  if [ -z "$policy_componentOverride" ] && [ "$policy_componentFromNative" = 1 ] && [ -n "$native_test_component" ]; then policy_component=$native_test_component; fi
  case "$policy_component" in packages/*) policy_packageComponent=1 ;; *) policy_packageComponent=0 ;; esac
  native_command_policy_finish || return $?
}
`;

export function posixQuote(value) {
  return `'${String(value).replace(/'/g, `'\"'\"'`)}'`;
}

export function powershellQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

export function powershellNativeArgument(value) {
  const escaped = String(value).replace(/(\\*)"/g, (_match, backslashes) => (
    `${backslashes}${backslashes}\\"`
  ));
  return powershellQuote(escaped);
}

export function buildRemotePowerShellCommand(script) {
  return `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(String(script), 'utf16le').toString('base64')}`;
}

export function prependRemotePath(target, script) {
  const entries = Array.isArray(target.remotePath) ? target.remotePath.map(String) : [];
  const workerHome = String(target.cliHomeDir ?? '').replace(/[\\/]+$/, '');
  if (workerHome) entries.unshift(`${workerHome}/cache/pnpm-toolchain${target.platform === 'windows' ? '' : '/bin'}`);
  if (entries.length === 0) return script;
  if (target.platform === 'windows') {
    return `$env:PATH = ${powershellQuote(entries.join(';'))} + [IO.Path]::PathSeparator + $env:PATH; ${script}`;
  }
  return `export PATH=${posixQuote(entries.join(':'))}:"$PATH"; ${script}`;
}

function requireRemoteRelativeWorkingDirectory(target, cwd) {
  const raw = String(cwd ?? '.').trim() || '.';
  if (/\0|\r|\n/.test(raw)) {
    throw new Error('[dev-targets] invalid remote working directory');
  }
  const slashNormalized = raw.replace(/\\/g, '/');
  if (
    slashNormalized.startsWith('/')
    || /^[A-Za-z]:\//.test(slashNormalized)
    || slashNormalized.split('/').some((segment) => segment === '..')
  ) {
    throw new Error('[dev-targets] remote working directory must stay inside the synchronized repository');
  }
  const segments = slashNormalized.split('/').filter((segment) => segment && segment !== '.');
  const root = String(target.repoDir).replace(/[\\/]+$/, '');
  return segments.length ? `${root}/${segments.join('/')}` : root;
}

function normalizeRemoteEnvironment(environment) {
  const result = [];
  for (const [key, value] of Object.entries(environment ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new Error(`[dev-targets] invalid remote environment key: ${key}`);
    }
    const normalized = String(value ?? '');
    if (normalized.includes('\0')) {
      throw new Error(`[dev-targets] invalid remote environment value for ${key}`);
    }
    result.push([key, normalized]);
  }
  return result;
}

function requireRemoteExecutionId(executionId) {
  const normalized = String(executionId ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/.test(normalized)) {
    throw new Error('[dev-targets] remote execution id must be a path-safe opaque identifier');
  }
  return normalized;
}

function resolveRemoteExecutionPidFile(target, executionId) {
  const normalizedHome = String(target.cliHomeDir).replace(/[\\/]+$/, '');
  return `${normalizedHome}/remote-exec/${requireRemoteExecutionId(executionId)}.pid`;
}

// The run's recorded duration (executor) describes the run's own payload
// admission. Preparation steps and producers inside the payload are projected by
// their own recorded history on the worker (P03 ORCH 2026-11-18, P03-BROKER-W2).
const RUN_ADMISSION_DURATION_KEYS = ['HAPPIER_ADMISSION_DURATION_CLASS', 'HAPPIER_ADMISSION_DURATION_P99_MS'];

export function buildRemoteExecCommand(
  target,
  { executionId, arrivedAt, cwd = '.', commandArgs, environment = {}, preparation = null, commandPolicy = null,
    admissionClass = '', admissionMode = 'wait', lifetimeStdin = false, controlStdin = false, toolingRepoDir } = {},
) {
  if (toolingRepoDir) target = { ...target, repoDir: toolingRepoDir };
  let args = Array.isArray(commandArgs) ? commandArgs.map(String) : [];
  if (args.length === 0 || !args[0]) {
    throw new Error('[dev-targets] remote command is required');
  }
  if (args.some((value) => value.includes('\0'))) {
    throw new Error('[dev-targets] remote command arguments cannot contain NUL bytes');
  }
  const workingDirectory = requireRemoteRelativeWorkingDirectory(target, cwd);
  const runDurationEntries = normalizeRemoteEnvironment(environment).filter(([key]) => RUN_ADMISSION_DURATION_KEYS.includes(key));
  const environmentEntries = normalizeRemoteEnvironment(environment).filter(([key]) => !RUN_ADMISSION_DURATION_KEYS.includes(key));
  const normalizedExecutionId = requireRemoteExecutionId(executionId);
  const browserPreparation = commandPolicy?.browserRunner === '1' ? [
    'node', `${target.executorRepoDir ?? target.repoDir}/apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs`,
    '--prepare-playwright', `--repo-dir=${target.repoDir}`,
  ] : null;
  const pidFile = resolveRemoteExecutionPidFile(target, normalizedExecutionId);
  if (target.platform !== 'windows' && (preparation || admissionClass || browserPreparation)) {
    const repoDir = requireRemoteRelativeWorkingDirectory(target, '.');
    const policy = commandPolicy ?? resolveRemoteCommandPolicy(args, { cwd: workingDirectory, repoRoot: repoDir, env: environment });
    if (policy.admissionScript && ['sh', 'bash'].includes(commandBasename(args[0])) && args.length === 3) {
      args = [args[0], args[1], policy.admissionScript];
    }
    // The run's one arrival covers its preparation and its payload admission.
    const carriedArrival = Number(environment.HAPPIER_COMMIT_GATE_ARRIVED_AT ?? arrivedAt);
    const runArrival = Number.isSafeInteger(carriedArrival) && carriedArrival > 0 ? carriedArrival : Date.now();
    const body = ['set -euo pipefail', `cd -- ${posixQuote(repoDir)}`,
      `export HAPPIER_COMMIT_GATE_ARRIVED_AT=${posixQuote(runArrival)}`];
    const defaultBuildMode = environment.HAPPIER_WORKSPACE_BUILD_MODE ?? preparation?.defaultBuildMode
      ?? policy.preparationBuildMode;
    body.push(`export HAPPIER_WORKSPACE_BUILD_MODE=${posixQuote(defaultBuildMode)}`);
    const cacheEnv = `env ${posixQuote(`HAPPIER_STACK_PM_CACHE_BASE_DIR=${String(target.cliHomeDir).replace(/[\\/]+$/, '')}/cache`)}`;
    // P03 ORCH 2026-11-17: preparation steps are admitted at the rank of the run they prepare.
    const preparesEnv = admissionClass ? ` ${posixQuote(`HAPPIER_ADMISSION_PREPARES_CLASS=${admissionClass}`)}` : '';
    const workspacePreparationFollows = preparation?.componentRelativeDir != null;
    if (preparation?.bootstrap) {
      const prefix = `${String(target.cliHomeDir).replace(/[\\/]+$/, '')}/cache/pnpm-toolchain`;
      body.push(`export npm_config_prefix=${posixQuote(prefix)}`, `export PATH=${posixQuote(`${prefix}/bin`)}:"$PATH"`);
      const diskOwner = posix.join(target.executorRepoDir ?? repoDir, 'apps/stack/scripts/utils/dev_targets/worker_disk_budget.mjs');
      body.push(`${cacheEnv} node ${posixQuote(diskOwner)} --admit --cold-dependencies --class=dependency-install ${posixQuote(`--repo=${repoDir}`)} >/dev/null`);
      body.push(`${cacheEnv}${preparesEnv} node ./apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs --execution-placement=remote ${posixQuote(`--validation-kind=${preparation.validationKind}`)} ${posixQuote(`--component-relative-dir=${preparation.bootstrapComponentRelativeDir ?? '.'}`)} ${posixQuote(`--default-build-mode=${defaultBuildMode}`)}${workspacePreparationFollows ? ' --workspace-preparation-follows' : ''}`);
    }
    const preparationArgs = [];
    if (workspacePreparationFollows) {
      requireRemoteRelativeWorkingDirectory(target, preparation.componentRelativeDir);
      preparationArgs.push(`--component-relative-dir=${preparation.componentRelativeDir}`,
        `--validation-kind=${preparation.validationKind}`,
        `--preparation-scope=${policy.preparationScope}`, `--repo-dir=${repoDir}`);
      if (policy.requiredTools) preparationArgs.push(`--required-tools=${policy.requiredTools.replaceAll(' ', ',')}`);
      if (policy.uiAssetPreparation) preparationArgs.push(`--ui-asset-preparation=${policy.uiAssetPreparation}`);
      const setupArgs = [...preparationArgs, `--default-build-mode=${defaultBuildMode}`];
      if (FOCUSED_TEST_ADMISSION_CLASSES.includes(policy.heavyClass)) {
        setupArgs.push('--focused-test');
        const config = resolveDirectVitestConfig(args, preparation.componentRelativeDir, cwd);
        if (config) setupArgs.push(`--vitest-config=${config}`);
      }
      body.push(`${cacheEnv}${preparesEnv} node ./apps/stack/scripts/utils/dev_targets/remote_validation_preparation.mjs ${setupArgs.map(posixQuote).join(' ')}`);
    }
    body.push(`cd -- ${posixQuote(workingDirectory)}`);
    if (browserPreparation) body.push(browserPreparation.map(posixQuote).join(' '));
    let payloadCommand = '';
    if (admissionClass) {
      // Dependency/build lock holders can need admission themselves. Only
      // reserve the payload envelope once preparation has released its locks;
      // dist compilers acquire their own canonical admission before their lock.
      // Resolve physical installed-tree identity on the executing worker.
      body.push(`workspace_locks=$(node ${posixQuote(`${repoDir}/apps/stack/scripts/utils/dev_targets/remote_commands.mjs`)} --workspace-locks ${[repoDir, policy.workspaceLock, policy.bootstrap, policy.validation, policy.commandClass].map(posixQuote).join(' ')})`);
      const admittedArgs = ['env', `HAPPIER_STACK_PM_CACHE_BASE_DIR=${String(target.cliHomeDir).replace(/[\\/]+$/, '')}/cache`,
        ...runDurationEntries.map(([key, value]) => `${key}=${value}`), `${repoDir}/apps/stack/bin/hstack-exec`, '--heavyweight-admission',
        `--class=${admissionClass}`, `--machine=${target.name}`, `--failure-id=${normalizedExecutionId}`,
        ...preparationArgs, ...(admissionMode === 'try' ? ['--no-wait'] : [])];
      const admittedCommand = `${admittedArgs.map(posixQuote).join(' ')} "--workspace-locks=$workspace_locks" -- ${args.map(posixQuote).join(' ')}`;
      const facts = normalizeCommandArguments(args, workingDirectory, repoDir);
      if (policy.selfPublisher !== '1') {
        if (REMOTE_COMMAND_CLASSIFICATION.packageManagerCommands.includes(facts.manager) && facts.manager !== 'npx') {
          // The synchronized selected-host manifest owns this decision. A
          // publisher does not own placement, only its own payload admission.
          body.push(`publisher_policy=$(node ${posixQuote(`${repoDir}/apps/stack/scripts/utils/dev_targets/remote_commands.mjs`)} --publisher-policy ${[repoDir, workingDirectory, ...args].map(posixQuote).join(' ')})`);
          payloadCommand = `case "$publisher_policy" in '1 '*) exec ${args.map(posixQuote).join(' ')} ;; '0 '*) exec ${admittedCommand} ;; *) exit 2 ;; esac`;
        } else payloadCommand = `exec ${admittedCommand}`;
      }
    }
    body.push(payloadCommand || `exec ${args.map(posixQuote).join(' ')}`);
    args = ['bash', '-c', body.join('; ')];
  }
  if (target.platform === 'windows') {
    return wrapRemoteScript(
      target,
      [
        '$ErrorActionPreference = "Stop"',
        "$ProgressPreference = 'SilentlyContinue'",
        `$pidFile = ${powershellQuote(pidFile)}`,
        'New-Item -ItemType Directory -Force -Path (Split-Path -Parent $pidFile) | Out-Null',
        '$selfProcess = Get-Process -Id $PID',
        '"$PID|$($selfProcess.StartTime.ToUniversalTime().Ticks)" | Set-Content -LiteralPath $pidFile -Encoding Ascii -NoNewline',
        'try { '
          + `Set-Location -LiteralPath ${powershellQuote(workingDirectory)}; `
          + environmentEntries.map(([key, value]) => `$env:${key} = ${powershellQuote(value)}; `).join('')
          + (browserPreparation ? `& ${browserPreparation.map(powershellNativeArgument).join(' ')}; ` : '')
          + `& ${args.map(powershellNativeArgument).join(' ')}; `
          + '$commandStatus = $LASTEXITCODE; '
          + 'if ($null -eq $commandStatus) { $commandStatus = 0 }; '
          + 'exit $commandStatus '
          + '} finally { Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath $pidFile }',
      ].join('; '),
    );
  }
  const body = [
      'set -euo pipefail',
      `cd -- ${posixQuote(workingDirectory)}`,
      ...environmentEntries.map(([key, value]) => `export ${key}=${posixQuote(value)}`),
      `exec ${args.map(posixQuote).join(' ')}`,
  ].join('; ');
  const custody = `${requireRemoteRelativeWorkingDirectory(target, '.')}/apps/stack/scripts/utils/dev_targets/remote_execution_custody.sh`;
  // Custody must let the browser worker finish closing its detached Chromium
  // session after controller loss, just as the foreground browser owner does.
  const browserKind = environment.HAPPIER_STACK_PROCESS_KIND === 'browser' ? 'HAPPIER_STACK_PROCESS_KIND=browser ' : '';
  return wrapRemoteScript(target, `exec env ${lifetimeStdin ? 'HAPPIER_REMOTE_EXEC_LIFELINE=1 ' : ''}${controlStdin ? 'HAPPIER_REMOTE_EXEC_CONTROL_STDIN=1 ' : ''}${browserKind}bash ${posixQuote(custody)} run ${posixQuote(pidFile)} ${posixQuote(normalizedExecutionId)} bash -c ${posixQuote(body)}`);
}

export function buildRemoteQaBrowserStopCommand(target, { stackName, ownerStartedAt }) {
  if (target.platform !== 'posix') throw new Error('[dev-targets] QA browser retirement requires a POSIX host');
  const paths = resolveRemoteStackStatePaths(target, { stackName, runtimeMode: 'controlled' });
  const helper = `${String(target.repoDir).replace(/[\\/]+$/, '')}/apps/stack/scripts/utils/dev_targets/qa_browser_retirement.mjs`;
  // Retirement only needs OS ownership/lifecycle leaves. Neither mirror admission
  // nor an inherited source-runtime preload may acquire dependency custody here.
  // Replace the login shell on both paths so its EXIT/logout hooks cannot
  // overwrite the unavailable-helper status before SSH returns it.
  // An older helper must never interpret scoped retirement as a full Stack sweep.
  const scope = ownerStartedAt === undefined ? '--stop-stack' : '--stop-owner';
  const ownerArg = ownerStartedAt === undefined ? '' : ` ${posixQuote(ownerStartedAt)}`;
  return wrapRemoteScript(target, `set -e; if ! test -f ${posixQuote(helper)}; then echo 'browser cleanup helper unavailable' >&2; exec /bin/sh -c 'exit 127'; fi; exec env -u NODE_OPTIONS node --experimental-strip-types ${posixQuote(helper)} ${scope} ${posixQuote(stackName)} ${posixQuote(paths.stackEnvPath)}${ownerArg}`);
}

export function buildRemoteCancelCommand(target, { executionId, toolingRepoDir } = {}) {
  if (toolingRepoDir) target = { ...target, repoDir: toolingRepoDir };
  const normalizedExecutionId = requireRemoteExecutionId(executionId);
  const pidFile = resolveRemoteExecutionPidFile(target, normalizedExecutionId);
  if (target.platform === 'windows') {
    return wrapRemoteScript(
      target,
      [
        '$ErrorActionPreference = "Stop"',
        "$ProgressPreference = 'SilentlyContinue'",
        `$pidFile = ${powershellQuote(pidFile)}`,
        'if (-not (Test-Path -LiteralPath $pidFile)) { exit 0 }',
        'try { '
          + '$identity = (Get-Content -Raw -LiteralPath $pidFile).Trim().Split(\'|\'); '
          + 'if ($identity.Count -ne 2) { exit 0 }; '
          + '[int]$remoteProcessId = 0; [long]$remoteStartTicks = 0; '
          + 'if (-not [int]::TryParse($identity[0], [ref]$remoteProcessId)) { exit 0 }; '
          + 'if (-not [long]::TryParse($identity[1], [ref]$remoteStartTicks)) { exit 0 }; '
          + '$remoteProcess = Get-Process -Id $remoteProcessId -ErrorAction SilentlyContinue; '
          + 'if ($null -eq $remoteProcess -or $remoteProcess.StartTime.ToUniversalTime().Ticks -ne $remoteStartTicks) { '
          + 'Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath $pidFile; exit 0 }; '
          + 'taskkill.exe /PID $remoteProcessId /T /F | Out-Null; '
          + 'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; '
          + 'Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath $pidFile; '
          + 'exit 0 '
          + '} catch { Write-Error $_; exit 1 }',
      ].join('; '),
    );
  }
  const custody = `${requireRemoteRelativeWorkingDirectory(target, '.')}/apps/stack/scripts/utils/dev_targets/remote_execution_custody.sh`;
  return wrapRemoteScript(target, `bash ${posixQuote(custody)} cancel ${posixQuote(pidFile)} ${posixQuote(normalizedExecutionId)}`);
}

export function wrapRemoteScript(target, script) {
  const wrappedScript = prependRemotePath(target, script);
  if (target.platform === 'windows') {
    return buildRemotePowerShellCommand(wrappedScript);
  }
  // Replace SSH's shell so its logout hook cannot replace the actual status.
  return `exec bash -lc ${posixQuote(wrappedScript)}`;
}

function buildWindowsOrphanedMutagenCleanupScript() {
  return [
    'try {',
    `  $mutagenAgents = @(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'mutagen-agent.exe'" -ErrorAction SilentlyContinue);`,
    '  foreach ($agent in $mutagenAgents) {',
    '    $launcher = Get-CimInstance -ClassName Win32_Process -Filter ("ProcessId = {0}" -f $agent.ParentProcessId) -ErrorAction SilentlyContinue;',
    "    if ($null -eq $launcher -or $launcher.Name -ne 'cmd.exe') { continue };",
    '    $sshParentPid = [int]$launcher.ParentProcessId;',
    '    if (-not (Get-Process -Id $sshParentPid -ErrorAction SilentlyContinue)) {',
    '      & taskkill.exe /PID ([string]$launcher.ProcessId) /T /F | Out-Null',
    '    }',
    '  }',
    '} catch { }',
  ].join(' ');
}

export function renderCommandReplicaOwner({ repoDir, executorRepoDir }) {
  return JSON.stringify({ version: 1, repoDir, executorRepoDir });
}

export function buildRemoteEnsureDirectoriesCommand(target, options = {}) {
  const additional = usesRetainedRemoteStackState(options.runtimeMode)
    ? (() => { const paths = resolveRemoteStackStatePaths(target, options); return [paths.stackBaseDir, paths.cliHomeDir, paths.workspaceDir]; })()
    : [];
  if (target.platform === 'windows') {
    return wrapRemoteScript(
      target,
      [
        '$ErrorActionPreference = "Stop"',
        "$ProgressPreference = 'SilentlyContinue'",
        buildWindowsOrphanedMutagenCleanupScript(),
        `New-Item -ItemType Directory -Force -Path ${powershellQuote(target.repoDir)} | Out-Null`,
        `New-Item -ItemType Directory -Force -Path ${powershellQuote(target.cliHomeDir)} | Out-Null`,
        ...additional.map(path => `New-Item -ItemType Directory -Force -Path ${powershellQuote(path)} | Out-Null`),
      ].join('; '),
    );
  }
  const replicaOwner = posix.join(target.repoDir, '.happier', 'command-replica.json');
  const commandReplica = options.commandReplica === true && target.executorRepoDir
    && posix.isAbsolute(target.executorRepoDir) && posix.isAbsolute(target.repoDir)
    && posix.dirname(target.repoDir) === posix.dirname(target.executorRepoDir)
    && target.repoDir !== target.executorRepoDir;
  const sourceAdmission = [];
  // An explicit `exit` in the login shell runs ~/.bash_logout under errexit;
  // Ubuntu's default one ends with a failing test where clear_console is absent.
  // The cold probe therefore skips the setup through else/fi, not an exit.
  let probeOnly = false;
  if (commandReplica) {
    sourceAdmission.push(`if ${options.requireSourceAdmission === true ? 'true' : `[ ! -f ${posixQuote(posix.join(target.repoDir, 'package.json'))} ]`}; then`);
    if (options.requiredAdditionalBytes === undefined) {
      // Probe without creating the destination. Only cold replicas cause the
      // source owner to inventory bytes and return for disk admission.
      sourceAdmission.push(`printf '%s\\n' '__HAPPIER_COMMAND_REPLICA_UNMATERIALIZED__'`, 'else');
      probeOnly = true;
    } else {
      if (!Number.isSafeInteger(options.requiredAdditionalBytes) || options.requiredAdditionalBytes < 0) {
        throw new Error('[dev-targets] invalid replica source byte measurement');
      }
      const diskFloor = target.hostDiskFloorBytes === undefined ? ''
        : ` ${posixQuote(`--minimum-free-bytes=${target.hostDiskFloorBytes}`)}`;
      sourceAdmission.push(`node ${posixQuote(posix.join(target.executorRepoDir, 'apps/stack/scripts/utils/dev_targets/worker_disk_budget.mjs'))} --admit --source-materialization --class=source-replica ${posixQuote(`--repo=${target.repoDir}`)} ${posixQuote(`--cache=${posix.join(target.cliHomeDir, 'cache')}`)} ${posixQuote(`--required-additional-bytes=${options.requiredAdditionalBytes}`)}${diskFloor}`);
    }
    if (!probeOnly) sourceAdmission.push('fi');
  }
  const replicaSetup = commandReplica ? [
    `mkdir -p -- ${posixQuote(posix.dirname(replicaOwner))}`,
    `replica_temporary=${posixQuote(`${replicaOwner}.tmp`)}.$$; printf '%s\\n' ${posixQuote(renderCommandReplicaOwner(target))} > "$replica_temporary"; mv -- "$replica_temporary" ${posixQuote(replicaOwner)}`,
    `touch -- ${posixQuote(target.repoDir)}`,
    `[ -f ${posixQuote(posix.join(target.repoDir, 'package.json'))} ] || printf '%s\\n' '__HAPPIER_COMMAND_REPLICA_UNMATERIALIZED__'`,
  ] : options.commandReplica === false || options.runtimeMode
    ? [`rm -f -- ${posixQuote(replicaOwner)}`] : [];
  return wrapRemoteScript(
    target,
    `set -euo pipefail; ${sourceAdmission.length ? `${sourceAdmission.join('\n')}\n` : ''}mkdir -p -- ${[target.repoDir, target.cliHomeDir, ...additional].map(posixQuote).join(' ')}; ${replicaSetup.join('; ')}${probeOnly ? '\nfi' : ''}`,
  );
}

export const REMOTE_DOCTOR_RUNTIME_TARGET_PREFIX = '__HAPPIER_RUNTIME_TARGET__=';

export function buildRemoteDoctorCommand(target) {
  const runtimeTargetExpression = JSON.stringify(REMOTE_DOCTOR_RUNTIME_TARGET_PREFIX)
    + ' + JSON.stringify({platform:process.platform,arch:process.arch})';
  if (target.platform === 'windows') {
    return wrapRemoteScript(
      target,
      [
        '$ErrorActionPreference = "Stop"',
        ...REQUIRED_MANAGED_LIMA_GUEST_TOOLCHAIN.map(({ command, label }) => (
          `if (-not (Get-Command ${command} -ErrorAction SilentlyContinue)) { throw "${label} is required on the remote target" }`
        )),
        ...REQUIRED_MANAGED_LIMA_GUEST_TOOLCHAIN.flatMap(({ command }) => [
          `${command} --version`,
          'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
        ]),
        `node -p ${powershellNativeArgument(runtimeTargetExpression)}`,
        'exit $LASTEXITCODE',
      ].join('; '),
    );
  }
  return wrapRemoteScript(
    target,
    [
      'set -euo pipefail',
      ...REQUIRED_MANAGED_LIMA_GUEST_TOOLCHAIN.map(({ command, label }) => (
        `command -v ${command} >/dev/null || { echo "${label} is required on the remote target" >&2; exit 127; }`
      )),
      ...REQUIRED_MANAGED_LIMA_GUEST_TOOLCHAIN.map(({ command }) => `${command} --version`),
      `node -p ${posixQuote(runtimeTargetExpression)}`,
    ].join('; '),
  );
}

/**
 * Reads a Stack's own server identity record on a target, or with `serverIdentityId` replaces it
 * there (private directory and file, atomic rename). The record carry owner supplies the path.
 */
export function buildRemoteServerIdentityRecordCommand(target, { recordPath, serverIdentityId = null }) {
  const expression = serverIdentityId === null ? [
    "const fs = require('node:fs');",
    `try { process.stdout.write(fs.readFileSync(${JSON.stringify(recordPath)}, 'utf8')); }`,
    "catch (error) { if (error.code !== 'ENOENT') throw error; }",
  ].join('\n') : [
    "const fs = require('node:fs'), path = require('node:path');",
    `const recordPath = ${JSON.stringify(recordPath)};`,
    'fs.mkdirSync(path.dirname(recordPath), { recursive: true, mode: 0o700 });',
    'const temporaryPath = `${recordPath}.${process.pid}.tmp`;',
    `fs.writeFileSync(temporaryPath, ${JSON.stringify(`${serverIdentityId}\n`)}, { mode: 0o600 });`,
    'fs.renameSync(temporaryPath, recordPath);',
  ].join('\n');
  if (target.platform === 'windows') {
    return wrapRemoteScript(target, ['$ErrorActionPreference = "Stop"', `node -e ${powershellNativeArgument(expression)}`,
      'exit $LASTEXITCODE'].join('; '));
  }
  return wrapRemoteScript(target, ['set -euo pipefail', `exec node -e ${posixQuote(expression)}`].join('; '));
}

export function buildRemoteInstallCredentialCommand(target, { stagedPath, finalPath, clearAll = false }) {
  // Preserve target enrollment within an Account, but carry an explicit
  // controller re-login across Accounts. CLI auth owns selecting the Machine
  // for the new token subject; do not copy or rewrite its settings here.
  // Inline the existing decoder: credential seeding can precede mirror refresh.
  const expression = stagedPath === null ? [
    "const fs = require('node:fs'), path = require('node:path');",
    `const finalPath = ${JSON.stringify(finalPath)};`,
    'const home = path.dirname(path.dirname(path.dirname(finalPath)));',
    "fs.rmSync(finalPath, { force: true });",
    "fs.rmSync(path.join(home, 'access.key'), { force: true });",
    ...(clearAll ? [
      "const servers = path.join(home, 'servers');",
      "if (fs.existsSync(servers)) for (const entry of fs.readdirSync(servers, { withFileTypes: true })) {",
      "  if (entry.isDirectory()) fs.rmSync(path.join(servers, entry.name, 'access.key'), { force: true });",
      '}',
    ] : []),
  ].join('\n') : [
    "const fs = require('node:fs'), path = require('node:path');",
    `const decodeJwtPayloadUnsafe = ${decodeJwtPayloadUnsafe.toString()};`,
    `const stagedPath = ${JSON.stringify(stagedPath)}, finalPath = ${JSON.stringify(finalPath)};`,
    "const seed = fs.readFileSync(stagedPath, 'utf8');",
    "const existing = fs.existsSync(finalPath) ? fs.readFileSync(finalPath, 'utf8') : '';",
    'const accountId = raw => {',
    '  try {',
    '    const sub = decodeJwtPayloadUnsafe(JSON.parse(raw).token)?.sub;',
    "    return typeof sub === 'string' && sub.trim() ? sub.trim() : null;",
    '  } catch { return null; }',
    '};',
    'const seedAccountId = accountId(seed), existingAccountId = accountId(existing);',
    'if (!existing || (seedAccountId && existingAccountId && seedAccountId !== existingAccountId)) {',
    '  fs.mkdirSync(path.dirname(finalPath), { recursive: true, mode: 0o700 });',
    "  if (process.platform !== 'win32') {",
    '    fs.chmodSync(path.dirname(finalPath), 0o700);',
    '    fs.chmodSync(stagedPath, 0o600);',
    '  }',
    '  fs.renameSync(stagedPath, finalPath);',
    '} else { fs.unlinkSync(stagedPath); }',
  ].join('\n');
  if (target.platform === 'windows') {
    return wrapRemoteScript(
      target,
      [
        '$ErrorActionPreference = "Stop"',
        `node -e ${powershellNativeArgument(expression)}`,
        'exit $LASTEXITCODE',
      ].join('; '),
    );
  }
  return wrapRemoteScript(
    target,
    [
      'set -euo pipefail',
      `exec node -e ${posixQuote(expression)}`,
    ].join('; '),
  );
}

function requireServicePort(value, label, { optional = false } = {}) {
  if (optional && value == null) return null;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`[dev-targets] ${label} must be an integer from 1024 to 65535`);
  }
  return port;
}

function normalizeRemoteServerRuntimeConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('[dev-targets] remote server placement requires a supported server runtime configuration');
  }
  const environment = config.environment ?? {};
  if (!environment || typeof environment !== 'object' || Array.isArray(environment)) {
    throw new Error('[dev-targets] remote server semantic environment must be an object');
  }
  const envProvider = environment.HAPPIER_DB_PROVIDER;
  if (
    config.dbProvider != null
    && envProvider != null
    && String(config.dbProvider).trim().toLowerCase() !== String(envProvider).trim().toLowerCase()
  ) {
    throw new Error('[dev-targets] remote server runtime DB provider configuration conflicts');
  }
  return resolveRemoteServerRuntimeConfig({
    serverComponentName: config.serverComponentName,
    env: {
      ...environment,
      ...(config.dbProvider != null ? { HAPPIER_DB_PROVIDER: config.dbProvider } : {}),
    },
  });
}

function requireStableOuterServerUrl(value, { label = '--server-public-url' } = {}) {
  const urlText = String(value ?? '').trim();
  if (!urlText || /[\0\r\n]/.test(urlText)) {
    throw new Error(`[dev-targets] remote server placement requires a stable outer ${label}`);
  }
  let url;
  try {
    url = new URL(urlText);
  } catch {
    throw new Error(`[dev-targets] remote server placement requires an HTTP(S) ${label}`);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(`[dev-targets] remote server placement requires an HTTP(S) ${label}`);
  }
  return urlText;
}

function buildRemoteDevArgs({ services, serverUrl, publicServerUrl, startMobile }) {
  const args = [];
  if (!services.server) args.push('--no-server');
  if (!services.expo) args.push('--no-ui');
  if (!services.daemon) args.push('--no-daemon');
  args.push('--no-browser', '--no-dev-targets', '--watch');
  if (services.expo && startMobile) args.push('--mobile');
  if (services.server) {
    if (publicServerUrl) args.push(`--server-public-url=${publicServerUrl}`);
  } else {
    args.push(`--server-url=${serverUrl}`);
    if (publicServerUrl) args.push(`--server-public-url=${publicServerUrl}`);
  }
  return args;
}

function formatPosixDevArg(arg) {
  const separator = arg.indexOf('=');
  if (separator < 0) return arg;
  return `${arg.slice(0, separator + 1)}${posixQuote(arg.slice(separator + 1))}`;
}

function formatPowerShellDevArg(arg) {
  const separator = arg.indexOf('=');
  if (separator < 0) return arg;
  return `${arg.slice(0, separator + 1)}${powershellQuote(arg.slice(separator + 1))}`;
}

function resolveRemoteTargetStackName(target, { stackName } = {}) {
  const controllerStackName = String(stackName ?? '').trim();
  const targetName = String(target?.name ?? '').trim().toLowerCase();
  if (!controllerStackName || !targetName) {
    throw new Error('[dev-targets] remote Stack identity requires controller Stack and target names');
  }
  const targetToken = targetName
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'target';
  const fingerprint = createHash('sha256')
    .update(`${controllerStackName}\0${targetName}\0${String(target.repoDir ?? '')}\0${String(target.cliHomeDir ?? '')}`)
    .digest('hex')
    .slice(0, 16);
  return `dev-target-${targetToken}-${fingerprint}`;
}

export function usesRetainedRemoteStackState(runtimeMode) {
  return runtimeMode === 'controlled' || runtimeMode === 'source-snapshot';
}

export function resolveRemoteStackStatePaths(target, { stackName, runtimeMode = 'source' } = {}) {
  const retainedState = usesRetainedRemoteStackState(runtimeMode);
  if (retainedState) {
    const pathApi = target.platform === 'windows' ? win32 : posix;
    const relativeHome = pathApi.relative(String(target.repoDir).replaceAll('\\', '/'), String(target.cliHomeDir).replaceAll('\\', '/'));
    if (!pathApi.isAbsolute(relativeHome) && relativeHome !== '..' && !relativeHome.startsWith(`..${pathApi.sep}`)) {
      throw new Error('[dev-targets] controlled CLI state and workspace must be outside the one-way source replica; configure an external target cli-home-dir');
    }
  }
  const remoteStackName = retainedState ? stackName : resolveRemoteTargetStackName(target, { stackName });
  const stackStorageDir = resolveRemoteStackStorageDir(target.cliHomeDir);
  const stackBaseDir = `${stackStorageDir}/${remoteStackName}`;
  return {
    activeServerId: buildStackStableScopeId({
      stackName: remoteStackName,
      cliIdentity: 'default',
    }),
    stackName: remoteStackName,
    stackStorageDir,
    stackBaseDir,
    stackEnvPath: `${stackBaseDir}/env`,
    cliHomeDir: retainedState ? `${stackBaseDir}/cli` : String(target.cliHomeDir).replace(/[\\/]+$/, ''),
    workspaceDir: `${stackBaseDir}/workspace`,
    serverLightDataDir: `${stackBaseDir}/server-light`,
  };
}

export function buildRemoteStackRetirementProbeCommand(target, { stackName, runtimeMode = 'source', preserveDaemon = false } = {}) {
  const { stackBaseDir, stackName: remoteStackName, stackEnvPath, cliHomeDir } = resolveRemoteStackStatePaths(target, { stackName, runtimeMode });
  const runtimeStatePath = `${stackBaseDir}/stack.runtime.json`;
  // Reboots leave state files behind. Runtime ownership, not file presence,
  // proves whether recorded processes still require retirement. Legacy Expo
  // records are checked separately because they can outlive their runner.
  const expression = [
    "const fs = require('node:fs'), path = require('node:path');",
    '(async () => {',
    `if (fs.existsSync(${JSON.stringify(runtimeStatePath)})) {`,
    ...remoteStackControlImports(target, { stackBaseDir, runtimeMode }),
    "  const { readStackRuntimeStateFile, hasTrustedStackRuntimeLifecycle } = await importStackControl('apps/stack/scripts/utils/stack/runtime_state.mjs');",
    `  const state = await readStackRuntimeStateFile(${JSON.stringify(runtimeStatePath)});`,
    '  if (!state) {',
    // A reboot retires the prior process lifetime even when its last state
    // write was lost. Current-boot corruption still cannot prove absence.
    `    fs.readFileSync(${JSON.stringify(runtimeStatePath)}, 'utf8');`,
    "    const bootedAt = Date.now() - require('node:os').uptime() * 1000;",
    `    if (!(fs.statSync(${JSON.stringify(runtimeStatePath)}).mtimeMs < bootedAt)) process.exit(1);`,
    '  }',
    // An interrupted full Stop must still account for a preserved daemon, but
    // its request alone cannot keep an already-retired runtime alive forever.
    `  if (await hasTrustedStackRuntimeLifecycle(state, ${JSON.stringify({ stackName: remoteStackName, envPath: stackEnvPath, cliHomeDir })}, { preserveDaemon: ${preserveDaemon === true} && !state?.stopRequest })) process.exit(1);`,
    '}',
    `const base = ${JSON.stringify(stackBaseDir)};`,
    "for (const [kind, file] of [['expo-dev','expo.state.json'],['mobile','expo.state.json'],['ui-dev','ui.state.json'],['mobile-dev','mobile.state.json']]) {",
    "  const root = path.join(base, kind); if (!fs.existsSync(root)) continue;",
    "  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {",
    "    if (!entry.isDirectory()) continue; const state = path.join(root, entry.name, file);",
    "    if (!fs.existsSync(state)) continue; const pid = Number(JSON.parse(fs.readFileSync(state, 'utf8')).pid);",
    "    if (!Number.isInteger(pid) || pid <= 1) continue;",
    "    try { process.kill(pid, 0); process.exit(1); } catch (error) { if (error.code !== 'ESRCH') throw error; }",
    '  }',
    '}',
    '})().catch(error => { console.error(error); process.exit(1); });',
  ].join('\n');
  return buildRemoteStackInlineCommand(target, runtimeMode, expression);
}

export function buildRemoteRuntimeSnapshotImportCommand(target, { stackName, archivePath, snapshotId, requiredComponents }) {
  const paths = resolveRemoteStackStatePaths(target, { stackName, runtimeMode: 'controlled' });
  const args = ['./apps/stack/scripts/utils/dev_targets/runtime_artifact_transfer.mjs', `--archive=${archivePath}`, `--stack-base-dir=${paths.stackBaseDir}`, `--snapshot-id=${snapshotId}`,
    ...(requiredComponents ? [`--required-components=${requiredComponents.join(',')}`] : [])];
  const quote = target.platform === 'windows' ? powershellQuote : posixQuote;
  return wrapRemoteScript(target, target.platform === 'windows'
    ? `$ErrorActionPreference = 'Stop'; Set-Location -LiteralPath ${quote(target.repoDir)}; node ${args.map(quote).join(' ')}; exit $LASTEXITCODE`
    : `set -euo pipefail; cd -- ${quote(target.repoDir)}; exec node ${args.map(quote).join(' ')}`);
}

export function buildRemoteStackDatabaseIdentityCommand(target, { stackName, configuredOnly = true }) {
  const runtimeMode = 'source-snapshot';
  const paths = resolveRemoteStackStatePaths(target, { stackName, runtimeMode });
  const controlImports = remoteStackControlImports(target, { ...paths, runtimeMode, controlComponent: 'server' });
  const expression = configuredOnly ? [
    '(async () => {',
    "const { readFile } = require('node:fs/promises');",
    ...controlImports,
    "const { parseEnvToObject } = await importStackControl('apps/stack/scripts/utils/env/dotenv.mjs');",
    "const { readLocalStackDatabaseIdentity } = await importStackControl('apps/stack/scripts/stack/stack_database_identity.mjs');",
    `const env = parseEnvToObject(await readFile(${JSON.stringify(paths.stackEnvPath)}, 'utf8'));`,
    `const identity = await readLocalStackDatabaseIdentity({ env, stackBaseDir: ${JSON.stringify(paths.stackBaseDir)} });`,
    'process.stdout.write(JSON.stringify(identity));',
    '})().catch(() => { process.exitCode = 1; });',
  ].join('\n') : [
    'function fail() { process.exitCode = 1; }',
    buildRuntimeSnapshotObservationExpression({ target, paths, services: { server: true }, databaseOnly: true, controlImports }),
  ].join('\n');
  return buildRemoteStackInlineCommand(target, runtimeMode, expression);
}

export function buildRemoteRuntimeSnapshotProbeCommand(target, { stackName, snapshotId, runtimeMode = 'controlled', services = {}, sourceUi = 'export', includeDaemonServerUrl = false, observeLive = false }) {
  const paths = resolveRemoteStackStatePaths(target, { stackName, runtimeMode });
  const statePath = paths.stackBaseDir + '/stack.runtime.json';
  const components = ['server', 'daemon'].filter(component => services[component] === true);
  const daemonEndpointProbe = includeDaemonServerUrl ? [
    'const daemonServerUrl = s.serverConnection?.internalServerUrl ?? (s.ports?.server ? `http://127.0.0.1:${s.ports.server}` : null);',
    "if (typeof daemonServerUrl !== 'string' || !daemonServerUrl) fail('daemon_server_endpoint_missing');",
    'observed.daemonServerUrl = daemonServerUrl;',
    'observed.serverPort = s.ports?.server ?? null;',
  ] : [];
  const sourceProbe = [
    'const sourceRuntimeIdentities = {};',
    `for (const component of ${JSON.stringify(components)}) {`,
    '  const identity = s.sourceRuntimeIdentities?.[component];',
    "  if (typeof identity?.selected !== 'string' || !identity.selected) fail('runtime_identity_missing', { component });",
    "  if (identity.loaded !== identity.selected) fail('runtime_identity_not_loaded', { component });",
    '  sourceRuntimeIdentities[component] = { selected: identity.selected, loaded: identity.loaded };',
    '}',
    "if (!Object.keys(sourceRuntimeIdentities).length) fail('runtime_identity_missing');",
    'const observed = { sourceRuntimeIdentities, startedAt: s.startedAt };',
    ...daemonEndpointProbe,
    ...(services.server ? [
      sourceUi === 'auto'
        ? "if (s.sourceUi !== 'export' && s.sourceUi !== 'borrowed') fail('runtime_ui_mode_mismatch'); observed.sourceUi = s.sourceUi;"
        : `if (s.sourceUi !== ${JSON.stringify(sourceUi === 'export' ? 'export' : 'disabled')}) fail('runtime_ui_mode_mismatch'); observed.sourceUi = s.sourceUi;`,
      "if (s.sourceUi === 'export') {",
      "  if (typeof s.sourceUiLaunch?.uiDir !== 'string' || !s.sourceUiLaunch.uiDir.trim()) fail('runtime_ui_launch_missing');",
      '  observed.sourceUiLaunch = { uiDir: s.sourceUiLaunch.uiDir };',
      '}',
    ] : []),
    'process.stdout.write(JSON.stringify(observed));',
  ].join('\n');
  const expression = [
    "const fs=require('node:fs');",
    `const statePath=${JSON.stringify(statePath)};`,
    "function fail(code, details = {}) { process.stderr.write(JSON.stringify({ ok: false, error: { code, statePath, ...details, recovery: 'Inspect this target with dev-targets status/doctor and recover the named Stack through stack start --restart.' } }) + '\\n'); process.exit(1); }",
    "let raw; try { raw=fs.readFileSync(statePath,'utf8'); } catch(error) { fail(error.code === 'ENOENT' ? 'runtime_state_missing' : 'runtime_state_unreadable', { causeCode: error.code }); }",
    "if (!raw.trim()) fail('runtime_state_empty');",
    "let s; try { s=JSON.parse(raw); } catch { fail('runtime_state_invalid'); }",
    "if (!s || typeof s !== 'object' || Array.isArray(s)) fail('runtime_state_invalid');",
    observeLive && runtimeMode === 'source-snapshot'
      ? buildRuntimeSnapshotObservationExpression({ target, paths, services,
        controlImports: remoteStackControlImports(target, { ...paths, runtimeMode,
          controlComponent: services.server ? 'server' : 'daemon' }) })
      : runtimeMode === 'source-snapshot'
      ? sourceProbe
      : includeDaemonServerUrl ? ['const observed = {};', ...daemonEndpointProbe, 'process.stdout.write(JSON.stringify(observed));'].join('\n')
        : `if (s.runtimeSnapshotId!==${JSON.stringify(snapshotId)}) fail('runtime_snapshot_mismatch');`,
  ].join('');
  return buildRemoteStackInlineCommand(target, runtimeMode, expression);
}

// These belong to the target's Stack wrapper/initializer even when the current
// service selection does not emit them. Other explicit stack env entries are
// operator configuration, rather than inherited controller process state.
const REMOTE_STACK_ENV_FILE_KEYS = {
  server: 'HAPPIER_STACK_REMOTE_SERVER_ENV_FILE',
  daemon: 'HAPPIER_STACK_REMOTE_DAEMON_ENV_FILE',
};

// The placed source selection supplies its tooling pin in the worker launcher.
const REMOTE_STACK_TOOLING_PIN = 'HAPPIER_STACK_COMMITTED_TOOLING_REPO';
const REMOTE_STACK_SOURCE_NODE_ARGS = ['--conditions=happier-source', '--import=./packages/cli-common/registerSourceRuntime.mjs'];

const REMOTE_STACK_PLACEMENT_ENV_KEYS = new Set([
  REMOTE_STACK_TOOLING_PIN,
  ...Object.values(REMOTE_STACK_ENV_FILE_KEYS),
  'PATH', 'HOME', 'USERPROFILE', 'PWD', 'OLDPWD',
  'HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID',
  'HAPPIER_STACK_HOME_DIR', 'HAPPIER_STACK_STORAGE_DIR', 'HAPPIER_STACK_WORKSPACE_DIR',
  'HAPPIER_STACK_RUNTIME_DIR', 'HAPPIER_STACK_RUNTIME_STATE_PATH', 'HAPPIER_STACK_ENV_FILE',
  'HAPPIER_STACK_STACK', 'HAPPIER_STACK_REPO_DIR', 'HAPPIER_STACK_CLI_HOME_DIR',
  'HAPPIER_STACK_PM_CACHE_BASE_DIR', 'HAPPIER_STACK_INVOKED_CWD', 'HAPPIER_STACK_UI_BUILD_DIR',
  'HAPPIER_STACK_LOG_TEE_DIR', 'HAPPIER_STACK_RUNNER_LOG_PATH', 'HAPPIER_STACK_CLI_ROOT_DISABLE',
  'HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES', 'HAPPIER_STACK_UPDATE_CHECK', 'HAPPIER_STACK_SOURCE_MIRROR',
  'HAPPIER_STACK_SERVER_COMPONENT', 'HAPPIER_STACK_SERVER_PORT', 'HAPPIER_DB_PROVIDER',
  'HAPPIER_SERVER_LIGHT_DATA_DIR', 'HAPPIER_SERVER_LIGHT_FILES_DIR', 'HAPPIER_SERVER_LIGHT_DB_DIR',
  'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_CANONICAL_SERVER_URL',
  'HAPPIER_STACK_DAEMON_WAIT_FOR_AUTH', 'HAPPIER_DEV_TARGET_EXECUTION',
  'HAPPIER_STACK_EXPO_DEV_PORT', 'HAPPIER_STACK_EXPO_DEV_PORT_STRATEGY', 'HAPPIER_STACK_EXPO_HOST',
  'HAPPIER_STACK_EXPO_PUBLIC_PORT', 'EXPO_PACKAGER_PROXY_URL', 'HAPPIER_STACK_EXPO_SOURCE_STACK',
  // This is an invocation-only diagnostic, not retained Stack configuration.
  'HAPPIER_STACK_SERVER_CPU_PROF',
]);

// stack new creates these worker-local defaults. Storage, identity, auth-seed
// ownership and managed-infrastructure credentials must survive projection;
// arbitrary worker hand edits are not another operator configuration source.
const REMOTE_STACK_RETAINED_ENV_KEYS = [
  ...REMOTE_STACK_PLACEMENT_ENV_KEYS,
  'HAPPIER_STACK_STACK_REMOTE', 'HAPPIER_STACK_AUTO_AUTH_SEED', 'HAPPIER_STACK_AUTH_SEED_FROM',
  'HAPPIER_STACK_QA_DAEMON_TARGETS', 'HAPPIER_STACK_QA_BROWSER_TARGETS', 'HAPPIER_STACK_RUNTIME_MODE',
  'HAPPIER_STACK_MANAGED_INFRA', 'HAPPIER_STACK_PG_USER', 'HAPPIER_STACK_PG_PASSWORD', 'HAPPIER_STACK_PG_DATABASE',
  'HAPPIER_STACK_HANDY_MASTER_SECRET_FILE', 'HAPPIER_STACK_SERVER_BACKEND_PORT',
  'HAPPIER_STACK_PG_PORT', 'HAPPIER_STACK_REDIS_PORT', 'HAPPIER_STACK_MINIO_PORT', 'HAPPIER_STACK_MINIO_CONSOLE_PORT',
  'DATABASE_URL', 'REDIS_URL', 'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'S3_BUCKET',
  'S3_HOST', 'S3_PORT', 'S3_USE_SSL', 'S3_PUBLIC_URL',
];

function selectRemoteOperatorStackEnvironment(entries, excludedKeys) {
  return entries.filter(([key, value]) => {
    // The host relay and target-local SQLite storage belong to their own owners.
    if (key === 'HAPPIER_STACK_IROH_RELAY' || excludedKeys.has(key)) return false;
    return key !== 'DATABASE_URL' || !value.trim().startsWith('file:');
  });
}

function readRemoteOperatorStackEnvironment(target, env, stackEnvLines, services) {
  const envPath = env.HAPPIER_STACK_ENV_FILE;
  if (!envPath) return { entries: [], workerFiles: [] };
  let stackEnv;
  try { stackEnv = parseEnvToObject(readFileSync(envPath, 'utf8')); }
  catch {
    throw Object.assign(new Error('[dev-targets] Cannot read the controller stack env file; restore it before starting placed services.'),
      { code: 'remote_stack_env_unreadable', retryable: false, phase: 'environment' });
  }
  const normalizeName = key => target.platform === 'windows' ? key.toUpperCase() : key;
  const excludedKeys = new Set([...REMOTE_STACK_PLACEMENT_ENV_KEYS,
    ...stackEnvLines.map(line => normalizeName(line.slice(0, line.indexOf('='))))]);
  const normalized = Object.entries(stackEnv).map(([key, value]) => [normalizeName(key), value]);
  const entries = selectRemoteOperatorStackEnvironment(normalized, excludedKeys);
  for (const [key, value] of entries) {
    if (/[\0]/.test(key) || /[\0]/.test(value)) {
      throw Object.assign(new Error('[dev-targets] Invalid operator stack env entry; environment names and values cannot contain NUL.'),
        { code: 'remote_stack_env_invalid', retryable: false, phase: 'environment' });
    }
  }
  const config = new Map(normalized);
  const workerFiles = Object.entries(REMOTE_STACK_ENV_FILE_KEYS)
    .filter(([service, variable]) => services[service] && config.has(variable))
    .map(([, variable]) => ({ variable, path: config.get(variable) }));
  return { entries, workerFiles };
}

const REMOTE_STACK_ENV_PATH_RECOVERY = 'Provision a readable file or directory at the configured path on this target, then update the controller stack env if its target path differs and start again. Files are not copied automatically.';

export function parseRemoteStackEnvironmentRefusal(line) {
  if (!line.startsWith('{"ok":false,"error":{"code":"remote_stack_env_path_unavailable",')) return null;
  let result;
  try { result = JSON.parse(line); } catch { return null; }
  const error = result?.error;
  if (result?.ok !== false || error?.code !== 'remote_stack_env_path_unavailable'
    || error.phase !== 'environment' || error.retryable !== false
    || typeof error.variable !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(error.variable)) return null;
  // Consume only the closed reason and variable name, never target-supplied
  // prose or payloads that might include an operator's environment value.
  const missingManagedNode = error.variable === 'HAPPIER_MANAGED_NODE_BIN' && error.reason === 'not_found'
    && typeof error.path === 'string' && error.path.length > 0;
  const detail = missingManagedNode
    ? ` Configured path ${JSON.stringify(error.path)} does not exist. Remove or correct HAPPIER_MANAGED_NODE_BIN in the controller stack env, then start again.`
    : ` ${REMOTE_STACK_ENV_PATH_RECOVERY}`;
  return Object.assign(new Error(`[dev-targets] ${error.code}: ${error.variable}.${detail}`), {
    code: error.code, phase: 'environment', retryable: false, variable: error.variable,
    ...(missingManagedNode ? { path: error.path, reason: error.reason } : {}),
    recovery: REMOTE_STACK_ENV_PATH_RECOVERY,
  });
}

function prepareRemoteOperatorStackEnvironment(target, entries) {
  const fileVariables = new Set(['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'GIT_SSL_CAINFO',
    'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE', 'HAPPIER_MANAGED_NODE_BIN']);
  const configured = new Map(entries);
  const targetPath = target.platform === 'windows' ? win32 : posix;
  const delimiter = target.platform === 'windows' ? ';' : ':';
  const paths = [];
  const environment = entries.map(([variable, value]) => {
    const index = /^GIT_CONFIG_VALUE_(\d+)$/.exec(variable)?.[1];
    const gitSetting = index === undefined ? '' : configured.get(`GIT_CONFIG_KEY_${index}`) ?? '';
    const file = fileVariables.has(variable) || /^http(?:\..+)?\.sslCAInfo$/i.test(gitSetting);
    const directory = variable === 'NODE_PATH' || variable === 'GIT_SSL_CAPATH' || /^http(?:\..+)?\.sslCAPath$/i.test(gitSetting);
    // An arbitrary value starting with '/' may be an HTTP prefix or another
    // scalar. Only settings with file/directory semantics are interpreted here.
    if (!value || (!file && !directory)) return [variable, value];
    const values = variable === 'NODE_PATH' ? value.split(delimiter).filter(Boolean) : [value];
    const resolved = values.map(value => targetPath.resolve(target.repoDir, value));
    paths.push(...resolved.map(path => ({ variable, path, file })));
    return [variable, resolved.join(variable === 'NODE_PATH' ? delimiter : '')];
  });
  return { environment, paths };
}

function refuseRemoteStackEnvironmentPath(variable, detail = {}) {
  process.stderr.write(JSON.stringify({ ok: false, error: {
    code: 'remote_stack_env_path_unavailable', phase: 'environment', retryable: false, variable, ...detail,
  } }) + '\n');
}

async function readWorkerStackEnvironmentFiles(files, parseDotenv) {
  const { stat, readFile } = require('node:fs/promises');
  const { isAbsolute } = require('node:path');
  const entries = [];
  for (const { variable, path } of files) {
    try {
      if (!isAbsolute(path) || !(await stat(path)).isFile()) throw new Error();
      const contents = await readFile(path, 'utf8');
      if (contents.includes('\0')) throw new Error();
      for (const [key, value] of parseDotenv(contents)) {
        entries.push([process.platform === 'win32' ? key.toUpperCase() : key, value]);
      }
    } catch {
      refuseRemoteStackEnvironmentPath(variable);
      return null;
    }
  }
  return entries;
}

function buildRemoteStackEnvironmentCommands(target, {
  operatorPaths, stackEnvPath, projectOperatorEnvironment, stackEnvLines, workerFiles,
  stackName, stackServerComponent, stackDbProvider, runtimeMode,
}) {
  const windows = target.platform === 'windows';
  // The frame is ASCII so Windows PowerShell can pipe it to Node using its default encoding.
  const readFrame = 'set +x; unset stackEnvironment; IFS= read -r stackEnvironment';
  const checkExit = 'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }';
  const pipeFrame = windows ? '$stackEnvironment | ' : `printf '%s' "$stackEnvironment" | `;
  // The program comes from the controller, like the surrounding SSH command.
  // Streaming the program too keeps the Windows process invocation short and
  // lets a new controller use an already-selected worker Stack checkout.
  const source = [
    'try {',
    "  const { frame, programs } = JSON.parse(Buffer.from(require('node:fs').readFileSync(0, 'utf8').trim(), 'base64').toString('utf8'));",
    '  eval(programs.project);',
    '} catch { process.stderr.write("[dev-targets] Stack environment projection failed.\\n"); process.exitCode = 1; }',
  ].join(' ');
  const nodeWithFrame = pipeFrame + 'node -e ' + (windows ? powershellNativeArgument(source) : posixQuote(source));
  const stackNewArgs = [
    ...(runtimeMode === 'source-snapshot' ? REMOTE_STACK_SOURCE_NODE_ARGS : []),
    './apps/stack/bin/hstack.mjs', 'stack', 'new', stackName,
    `--server=${stackServerComponent}`, `--db-provider=${stackDbProvider}`, `--repo=${target.repoDir}`,
    '--no-copy-auth', '--non-interactive', '--if-missing'];
  const pathCheck = [
    'for (const entry of frame.paths) {',
    '  try {',
    '    fs.accessSync(entry.path, fs.constants.R_OK);',
    // Git's explicit /dev/null configuration is a readable file input too.
    '    const directory = fs.statSync(entry.path).isDirectory();',
    '    if (entry.file ? directory : !directory) throw new Error();',
    '  } catch (error) {',
    "    const detail = entry.variable === 'HAPPIER_MANAGED_NODE_BIN' && error.code === 'ENOENT' ? { path: entry.path, reason: 'not_found' } : {};",
    '    refuseRemoteStackEnvironmentPath(entry.variable, detail);',
    '    process.exit(1);',
    '  }',
    '}',
  ].join('\n');
  const project = [
    refuseRemoteStackEnvironmentPath.toString(),
    "const fs = require('node:fs');",
    pathCheck,
    selectRemoteOperatorStackEnvironment.toString(),
    readWorkerStackEnvironmentFiles.toString(),
    "import('./apps/stack/scripts/utils/env/env_file.mjs').then(async ({ ensureEnvFileMutated }) => {",
    '  const updates = frame.lines.map(entry => {',
    "    const equals = entry.indexOf('='); return { key: entry.slice(0, equals), value: entry.slice(equals + 1) };",
    '  });',
    // Only the operator's stdin projection authorizes the database at creation.
    '  const operatorDatabaseUrl = updates.findLast(({ key }) => key === "DATABASE_URL")?.value;',
    '  const files = frame.workerFiles;',
    '  if (files.length) {',
    "    const { parseDotenv } = await import('./apps/stack/scripts/utils/env/dotenv.mjs');",
    '    const workerEntries = await readWorkerStackEnvironmentFiles(files, parseDotenv);',
    '    if (workerEntries === null) { process.exitCode = 1; return; }',
    `    const excluded = new Set([...${JSON.stringify([...REMOTE_STACK_PLACEMENT_ENV_KEYS])}, ...updates.map(({ key }) => key)]);`,
    '    for (const [key, value] of selectRemoteOperatorStackEnvironment(workerEntries, excluded)) updates.push({ key, value });',
    '  }',
    `  const envPath = ${JSON.stringify(stackEnvPath)};`,
    '  if (!fs.existsSync(envPath)) {',
    "    const { spawnSync } = require('node:child_process');",
    `    const args = ${JSON.stringify(stackNewArgs)};`,
    '    if (operatorDatabaseUrl) args.push("--database-url-stdin");',
    '    const result = spawnSync(process.execPath, args, { input: operatorDatabaseUrl ?? "", stdio: ["pipe", "inherit", "inherit"] });',
    '    if (result.error) throw result.error;',
    '    if (result.status !== 0) { process.exitCode = result.status ?? 1; return; }',
    '  }',
    '  if ((files.length || operatorDatabaseUrl) && process.platform !== "win32") await fs.promises.chmod(envPath, 0o600);',
    `  await ensureEnvFileMutated({ envPath, updates, removeKeys: [${JSON.stringify(REMOTE_STACK_TOOLING_PIN)}], retainKeys: ${JSON.stringify(projectOperatorEnvironment ? REMOTE_STACK_RETAINED_ENV_KEYS : null)} });`,
    '}).catch(() => { process.stderr.write("[dev-targets] Stack environment projection failed.\\n"); process.exitCode = 1; });',
  ].join('\n');
  return {
    payload: {
      frame: { lines: stackEnvLines, paths: operatorPaths, workerFiles },
      programs: { project },
    },
    startup: [
      ...(windows ? [] : [readFrame]),
      nodeWithFrame,
      ...(windows ? [checkExit, 'Remove-Variable stackEnvironment'] : ['unset stackEnvironment']),
      ...(runtimeMode === 'source-snapshot' ? [windows
        ? `$env:HAPPIER_STACK_REPO_DIR = ${powershellQuote(target.repoDir)}`
        : `export HAPPIER_STACK_REPO_DIR=${posixQuote(target.repoDir)}`] : []),
    ],
  };
}

function resolveRemoteStackStartInvocation(target, {
  services,
  env = process.env,
  serverUrl,
  publicServerUrl = '',
  canonicalServerUrl = '',
  stackName,
  remoteServerPort = null,
  remoteExpoPort = null,
  expoPublicPort = null,
  expoPublicUrl = '',
  startMobile = false,
  resolveServerPublicUrlOnTarget = false,
  resolveExpoPublicUrlOnTarget = false,
  remoteServerRuntimeConfig = null,
  deferDaemonStartUntilCredentials = false,
  attended = false,
  runtimeMode = 'source',
  runtimeSnapshotId = null,
  borrowedExpoProducerStackName = '',
  sourceUi = 'export',
  reuseSourceRuntime = false,
  refreshSourceRuntime = false,
  sourceUiLaunch = null,
  preparedSourceReload = false,
  sourceSelectionRollback = false,
  sourceStartRequestId,
  sourceCapturedAfter,
}) {
  const normalizedServices = {
    server: services?.server === true,
    expo: services?.expo === true,
    daemon: services?.daemon === true,
  };
  if (!Object.values(normalizedServices).some(Boolean)) {
    throw new Error('[dev-targets] remote Stack command requires at least one service');
  }
  const serverPort = normalizedServices.server
    ? requireServicePort(remoteServerPort, 'remote server port')
    : null;
  // Retained daemon-only commands still need their selected reverse-forward
  // port after a signed-out native worker has retired its runtime publication.
  const stackServerPort = serverPort ?? (usesRetainedRemoteStackState(runtimeMode) && normalizedServices.daemon
    ? remoteServerPort : null);
  const serverRuntimeConfig = normalizedServices.server
    ? normalizeRemoteServerRuntimeConfig(remoteServerRuntimeConfig)
    : null;
  const stablePublicServerUrl = normalizedServices.server
    ? (resolveServerPublicUrlOnTarget ? '' : requireStableOuterServerUrl(publicServerUrl))
    : publicServerUrl;
  // The signed auth audience belongs to the originating Stack: every client reaches this server
  // through the origin's canonical origin, so the remote server and daemon must consume that one instead of the
  // canonical origin the target would derive from its own Stack name and forwarded port.
  const originCanonicalServerUrl = (normalizedServices.server || normalizedServices.daemon) && String(canonicalServerUrl ?? '').trim()
    ? requireStableOuterServerUrl(canonicalServerUrl, { label: 'canonical server URL' })
    : '';
  const expoPort = normalizedServices.expo
    ? requireServicePort(remoteExpoPort, 'remote Expo port')
    : null;
  const stablePublicExpoPort = normalizedServices.expo && resolveExpoPublicUrlOnTarget
    ? requireServicePort(expoPublicPort, 'public Expo port')
    : null;
  const {
    activeServerId,
    stackName: remoteStackName,
    stackStorageDir,
    stackBaseDir,
    stackEnvPath,
    cliHomeDir,
    workspaceDir,
  } = resolveRemoteStackStatePaths(target, { stackName, runtimeMode });
  const stackServerComponent = serverRuntimeConfig?.serverComponentName ?? 'happier-server-light';
  const stackDbProvider = serverRuntimeConfig?.dbProvider ?? 'sqlite';
  const serviceEnvironment = { ...(serverRuntimeConfig?.environment ?? {}), ...projectRemoteIrohEnvironment(env) };
  if (runtimeMode === 'source-snapshot' && env.HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK) {
    serviceEnvironment.HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK = env.HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK;
  }
  if (runtimeMode === 'source-snapshot' && normalizedServices.server) Object.assign(serviceEnvironment, sourceWebExportDiagnosticEnv(env));
  // Co-located and separately placed services consume the same dev-only default.
  if (normalizedServices.daemon) serviceEnvironment.HAPPIER_WEB_LATENCY_TRACE ??= projectDevTargetDiagnosticsEnvironment(env).HAPPIER_WEB_LATENCY_TRACE;
  // The operator's source-built guest CLI (a path on this target) reaches the
  // daemon's managed installer, which reads it before any release download.
  if (normalizedServices.daemon) Object.assign(serviceEnvironment, projectRemoteGuestCliPayloadEnvironment(env));
  const stackEnvLines = [
    `HAPPIER_STACK_REPO_DIR=${target.repoDir}`,
    `HAPPIER_STACK_CLI_HOME_DIR=${cliHomeDir}`,
    ...(usesRetainedRemoteStackState(runtimeMode) ? [
      'HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES=0',
      'HAPPIER_STACK_UPDATE_CHECK=0',
      // The repository is this host's mirror: revisions come only from the controller.
      'HAPPIER_STACK_SOURCE_MIRROR=1',
      `HAPPIER_STACK_INVOKED_CWD=${workspaceDir}`,
      ...(borrowedExpoProducerStackName ? [`HAPPIER_STACK_EXPO_SOURCE_STACK=${borrowedExpoProducerStackName}`] : []),
    ] : []),
    `HAPPIER_STACK_SERVER_COMPONENT=${stackServerComponent}`,
    `HAPPIER_DB_PROVIDER=${stackDbProvider}`,
    ...Object.entries(serviceEnvironment).map(([key, value]) => `${key}=${value}`),
    'HAPPIER_DEV_TARGET_EXECUTION=1',
    ...(normalizedServices.daemon && deferDaemonStartUntilCredentials
      ? ['HAPPIER_STACK_DAEMON_WAIT_FOR_AUTH=1']
      : []),
    ...(stackServerPort ? [`HAPPIER_STACK_SERVER_PORT=${stackServerPort}`] : []),
    ...(usesRetainedRemoteStackState(runtimeMode) && stablePublicServerUrl ? [`HAPPIER_PUBLIC_SERVER_URL=${stablePublicServerUrl}`] : []),
    ...(originCanonicalServerUrl ? [`HAPPIER_CANONICAL_SERVER_URL=${originCanonicalServerUrl}`] : []),
    ...(expoPort ? [
      `HAPPIER_STACK_EXPO_DEV_PORT=${expoPort}`,
      'HAPPIER_STACK_EXPO_DEV_PORT_STRATEGY=stable',
      'HAPPIER_STACK_EXPO_HOST=localhost',
    ] : []),
    ...(stablePublicExpoPort ? [`HAPPIER_STACK_EXPO_PUBLIC_PORT=${stablePublicExpoPort}`] : []),
    ...(expoPublicUrl && !resolveExpoPublicUrlOnTarget ? [`EXPO_PACKAGER_PROXY_URL=${expoPublicUrl}`] : []),
  ];
  const { entries: operatorEntries, workerFiles } = readRemoteOperatorStackEnvironment(target, env, stackEnvLines, normalizedServices);
  const { environment: operatorEnvironment, paths: operatorPaths } = prepareRemoteOperatorStackEnvironment(target, operatorEntries);
  stackEnvLines.push(...operatorEnvironment.map(([key, value]) => `${key}=${value}`));
  const devArgs = usesRetainedRemoteStackState(runtimeMode)
    ? [runtimeMode === 'source-snapshot' ? '--runtime=source' : '--runtime', '--no-dev-targets', '--no-browser',
      // Leave automatic selection to the serving host's shared publication.
      // Explicit export continues to request finite producer work.
      ...(runtimeMode === 'source-snapshot' && normalizedServices.server && sourceUi === 'export' ? ['--ui=export'] : []),
      ...(runtimeMode === 'source-snapshot' && sourceCapturedAfter != null ? [`--source-after=${sourceCapturedAfter}`] : []),
      ...(runtimeMode === 'source-snapshot' && sourceStartRequestId ? [`--source-start-request-id=${sourceStartRequestId}`] : []),
      ...(runtimeMode === 'source-snapshot' ? ['--restart'] : []),
      ...(runtimeMode === 'source-snapshot' && reuseSourceRuntime && !refreshSourceRuntime ? ['--reuse-source-runtime',
        ...(preparedSourceReload ? ['--prepared-source-reload', ...(sourceSelectionRollback ? ['--source-selection-rollback'] : [])] : []),
        ...(normalizedServices.server && sourceUi === 'export' && sourceUiLaunch?.uiDir
          ? [`--source-ui-dir=${sourceUiLaunch.uiDir}`] : [])] : []),
      ...(!normalizedServices.server ? ['--no-server', `--server-url=${serverUrl}`] : []),
      ...(!normalizedServices.daemon ? ['--no-daemon'] : []),
      ...(!normalizedServices.server || (runtimeMode === 'source-snapshot'
        ? sourceUi !== 'export' && sourceUi !== 'auto' : Boolean(borrowedExpoProducerStackName)) ? ['--no-ui'] : [])]
    : buildRemoteDevArgs({
    services: normalizedServices,
    serverUrl,
    publicServerUrl: stablePublicServerUrl,
    startMobile,
  });
  // Per-start diagnostics travel as arguments, never retained Stack environment.
  if (normalizedServices.server && env.HAPPIER_STACK_SERVER_CPU_PROF === '1') devArgs.push('--server-cpu-prof');
  return {
    activeServerId,
    attended: attended === true,
    runtimeMode,
    runtimeSnapshotId,
    controlComponent: normalizedServices.server ? 'server' : 'daemon',
    sourceSelectionRollback,
    cliHomeDir,
    workspaceDir,
    devArgs,
    stackBaseDir,
    stackEnvLines,
    projectOperatorEnvironment: Boolean(env.HAPPIER_STACK_ENV_FILE),
    operatorPaths,
    workerFiles,
    stackEnvPath,
    stackServerComponent,
    stackDbProvider,
    stackName: remoteStackName,
    stackStorageDir,
  };
}

function remoteStackControlDirectory(target, { stackBaseDir, runtimeMode, controlComponent, sourceSelectionRollback }) {
  const mirror = JSON.stringify(target.repoDir);
  if (runtimeMode !== 'source-snapshot') return mirror;
  return `((${readPlacedStackControl.toString()})(${JSON.stringify({ sourceRoot: resolveStackSourceRuntimeDir(stackBaseDir),
    component: controlComponent,
    rollback: sourceSelectionRollback })}, { readFileSync: require('node:fs').readFileSync,
    existsSync: require('node:fs').existsSync, join: require('node:path').join })?.root ?? ${mirror})`;
}

export function remoteStackControlImports(target, invocation) {
  return [
    `const root = ${remoteStackControlDirectory(target, invocation)};`,
    "const controlUrl = relative => require('node:url').pathToFileURL(require('node:path').join(root, relative)).href;",
    "const importStackControl = relative => import(controlUrl(relative));",
    ...(invocation.runtimeMode === 'source-snapshot'
      ? ["await importStackControl('packages/cli-common/registerSourceRuntime.mjs');"] : []),
  ];
}

export function buildRemoteStackInlineCommand(target, runtimeMode, expression) {
  const windows = target.platform === 'windows';
  const source = runtimeMode === 'source-snapshot';
  const quote = windows ? (source ? powershellNativeArgument : powershellQuote) : posixQuote;
  return wrapRemoteScript(target, windows
    ? `${source ? "$env:NODE_OPTIONS = ''; node --conditions=happier-source" : 'node'} -e ${quote(expression)}; exit $LASTEXITCODE`
    : `${source ? 'exec env -u NODE_OPTIONS node --conditions=happier-source' : 'exec node'} -e ${quote(expression)}`);
}

function remoteStackWorkingDirectory(target, invocation) {
  const windows = target.platform === 'windows';
  const quote = windows ? powershellQuote : posixQuote;
  if (invocation.runtimeMode !== 'source-snapshot') return [windows
    ? `Set-Location -LiteralPath ${quote(target.repoDir)}` : `cd -- ${quote(target.repoDir)}`];
  const source = `process.stdout.write(${remoteStackControlDirectory(target, invocation)});`;
  // Resolve control custody without the replica's inherited preload. The
  // selected retained root already owns its install, just like preparation.
  return windows ? [
    "$env:NODE_OPTIONS = ''", `$stackControlRoot = node -e ${powershellNativeArgument(source)}`,
    'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
    `if ($stackControlRoot -ne ${quote(target.repoDir)}) { $env:${REMOTE_STACK_TOOLING_PIN} = $stackControlRoot } else { $env:${REMOTE_STACK_TOOLING_PIN} = $null }`,
    'Set-Location -LiteralPath $stackControlRoot',
  ] : [
    'unset NODE_OPTIONS', `stackControlRoot=$(node -e ${quote(source)})`,
    `if [ "$stackControlRoot" != ${quote(target.repoDir)} ]; then export ${REMOTE_STACK_TOOLING_PIN}="$stackControlRoot"; else unset ${REMOTE_STACK_TOOLING_PIN}; fi`,
    'cd -- "$stackControlRoot"',
  ];
}

function buildWindowsRemoteStackPrelude(target, invocation) {
  return [
    '$ErrorActionPreference = "Stop"',
    `$env:HAPPIER_HOME_DIR = ${powershellQuote(invocation.cliHomeDir)}`,
    `$env:HAPPIER_STACK_HOME_DIR = ${powershellQuote(target.cliHomeDir)}`,
    `$env:HAPPIER_STACK_CLI_HOME_DIR = ${powershellQuote(invocation.cliHomeDir)}`,
    `$env:HAPPIER_STACK_STORAGE_DIR = ${powershellQuote(invocation.stackStorageDir)}`,
    `$env:HAPPIER_STACK_PM_CACHE_BASE_DIR = ${powershellQuote(`${String(target.cliHomeDir).replace(/[\\/]+$/, '')}/cache`)}`,
    ...(invocation.runtimeMode === 'source-snapshot' ? ["$env:HAPPIER_STACK_CLI_ROOT_DISABLE = '1'"] : []),
    `$env:HAPPIER_STACK_STACK = ${powershellQuote(invocation.stackName)}`,
    `$env:HAPPIER_ACTIVE_SERVER_ID = ${powershellQuote(invocation.activeServerId)}`,
    `$env:HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID = ${powershellQuote(invocation.activeServerId)}`,
    ...(invocation.attended ? ["$env:HAPPIER_STACK_TUI = '1'"] : []),
    ...remoteStackWorkingDirectory(target, invocation),
    ...(usesRetainedRemoteStackState(invocation.runtimeMode) ? [
      `New-Item -ItemType Directory -Force -Path ${powershellQuote(invocation.cliHomeDir)},${powershellQuote(invocation.workspaceDir)} | Out-Null`,
      "$env:HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES = '0'",
      "$env:HAPPIER_STACK_UPDATE_CHECK = '0'",
    ] : []),
  ];
}

function buildPosixRemoteStackPrelude(target, invocation) {
  return [
    'set -euo pipefail',
    `export HAPPIER_HOME_DIR=${posixQuote(invocation.cliHomeDir)}`,
    `export HAPPIER_STACK_HOME_DIR=${posixQuote(target.cliHomeDir)}`,
    `export HAPPIER_STACK_CLI_HOME_DIR=${posixQuote(invocation.cliHomeDir)}`,
    `export HAPPIER_STACK_STORAGE_DIR=${posixQuote(invocation.stackStorageDir)}`,
    `export HAPPIER_STACK_PM_CACHE_BASE_DIR=${posixQuote(`${String(target.cliHomeDir).replace(/[\\/]+$/, '')}/cache`)}`,
    ...(invocation.runtimeMode === 'source-snapshot' ? ['export HAPPIER_STACK_CLI_ROOT_DISABLE=1'] : []),
    `export HAPPIER_STACK_STACK=${posixQuote(invocation.stackName)}`,
    `export HAPPIER_ACTIVE_SERVER_ID=${posixQuote(invocation.activeServerId)}`,
    `export HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID=${posixQuote(invocation.activeServerId)}`,
    ...(invocation.attended ? ['export HAPPIER_STACK_TUI=1'] : []),
    ...remoteStackWorkingDirectory(target, invocation),
    ...(usesRetainedRemoteStackState(invocation.runtimeMode) ? [
      `mkdir -p -- ${posixQuote(invocation.cliHomeDir)} ${posixQuote(invocation.workspaceDir)}`,
      'export HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES=0',
      'export HAPPIER_STACK_UPDATE_CHECK=0',
    ] : []),
  ];
}

function remoteStackLauncher(invocation, { quiet = false, scriptPath } = {}) {
  // Resolve tooling imports against the selected root before Node links the
  // entry. Stack entry points retain their existing dependency admission.
  if (invocation.runtimeMode === 'source-snapshot') {
    return `node ${REMOTE_STACK_SOURCE_NODE_ARGS.join(' ')} ${scriptPath ?? './apps/stack/bin/hstack.mjs'}`;
  }
  return scriptPath ? `node ${scriptPath}` : `pnpm ${quiet ? '--silent ' : ''}--filter @happier-dev/stack run`;
}

export function buildRemoteStackStopCommand(target, options) {
  const { runtimeMode = 'source', attended = false, preserveDaemon = false, retainedQaCuts } = options;
  const retainedCuts = retainedQaCuts ? JSON.stringify(retainedQaCuts) : null;
  const preserveDaemonArg = preserveDaemon === true ? ' --preserve-daemon' : '';
  // Retirement uses recorded Stack custody, not the service configuration
  // required to start it. Share the identity owner with startup and probes.
  const invocation = {
    ...resolveRemoteStackStatePaths(target, options),
    runtimeMode,
    attended: attended === true,
  };
  if (target.platform === 'windows') {
    return wrapRemoteScript(
      target,
      [
        ...buildWindowsRemoteStackPrelude(target, invocation),
        ...(retainedCuts === null ? [] : [`$env:${RETAINED_QA_CUTS_ENV} = ${powershellQuote(retainedCuts)}`]),
        "$env:HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES = '0'",
        "$env:HAPPIER_STACK_UPDATE_CHECK = '0'",
        `${remoteStackLauncher(invocation, { quiet: true })} stack stop ${powershellQuote(invocation.stackName)} --yes --no-docker${preserveDaemonArg} --json`,
        'exit $LASTEXITCODE',
      ].join('; '),
    );
  }
  return wrapRemoteScript(
    target,
    [
      ...buildPosixRemoteStackPrelude(target, invocation),
      ...(retainedCuts === null ? [] : [`export ${RETAINED_QA_CUTS_ENV}=${posixQuote(retainedCuts)}`]),
      'export HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES=0',
      'export HAPPIER_STACK_UPDATE_CHECK=0',
      `exec ${remoteStackLauncher(invocation, { quiet: true })} stack stop ${posixQuote(invocation.stackName)} --yes --no-docker${preserveDaemonArg} --json`,
    ].join('; '),
  );
}

export function buildRemoteStackCommand(target, options) {
  const invocation = resolveRemoteStackStartInvocation(target, options);
  const projection = buildRemoteStackEnvironmentCommands(target, invocation);
  const encode = payload => Buffer.from(JSON.stringify(payload)).toString('base64') + '\n';
  if (target.platform === 'windows') {
    // The default Windows SSH shell is cmd.exe. Keep its command line short
    // even when the Stack launch options or paths make the script long.
    const startupScript = prependRemotePath(target, [
      ...buildWindowsRemoteStackPrelude(target, invocation),
      ...projection.startup,
      `${remoteStackLauncher(invocation)} stack ${usesRetainedRemoteStackState(invocation.runtimeMode) ? 'start' : 'dev'} ${powershellQuote(invocation.stackName)} --background ${invocation.devArgs.map(formatPowerShellDevArg).join(' ')}`,
      'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
      remoteStackObserverInvocation(target, invocation, true),
      'exit $LASTEXITCODE',
    ].join('; '));
    const command = buildRemotePowerShellCommand([
      '$ErrorActionPreference = "Stop"',
      '$stackEnvironment = [Console]::ReadLine()',
      'if (-not $stackEnvironment) { exit 1 }',
      'try { $startup = [ScriptBlock]::Create(([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($stackEnvironment)) | ConvertFrom-Json).startupScript) } catch { [Console]::Error.WriteLine("[dev-targets] Stack environment projection failed."); exit 1 }',
      '. $startup',
    ].join('; '));
    return { command, input: encode({ ...projection.payload, startupScript }) };
  }
  const command = wrapRemoteScript(target, [
    ...buildPosixRemoteStackPrelude(target, invocation),
    ...projection.startup,
    `${remoteStackLauncher(invocation)} stack ${usesRetainedRemoteStackState(invocation.runtimeMode) ? 'start' : 'dev'} ${posixQuote(invocation.stackName)} --background ${invocation.devArgs.map(formatPosixDevArg).join(' ')}`,
    `exec ${remoteStackObserverInvocation(target, invocation, true)}`,
  ].join('; '));
  return { command, input: encode(projection.payload) };
}

function remoteStackObserverInvocation(target, invocation, observeStdin = false) {
  const quote = target.platform === 'windows' ? powershellQuote : posixQuote;
  const launcher = remoteStackLauncher(invocation, { scriptPath: './apps/stack/scripts/utils/dev_targets/runtime_observer.mjs' });
  return `${launcher} ${quote(invocation.stackBaseDir + '/stack.runtime.json')}${observeStdin ? ' --stdin-lifetime' : ''}`;
}

export function buildRemoteStackAttachCommand(target, { stackName, runtimeMode = 'source' }) {
  const invocation = { ...resolveRemoteStackStatePaths(target, { stackName, runtimeMode }), runtimeMode };
  return wrapRemoteScript(target, target.platform === 'windows'
    ? [...buildWindowsRemoteStackPrelude(target, invocation), remoteStackObserverInvocation(target, invocation), 'exit $LASTEXITCODE'].join('; ')
    : [...buildPosixRemoteStackPrelude(target, invocation), `exec ${remoteStackObserverInvocation(target, invocation)}`].join('; '));
}

export function buildRemoteStackHappierCommand(target, { stackName, runtimeMode = 'source', passthrough = [] }) {
  return buildRemoteStackOperationCommand(target, { stackName, runtimeMode, passthrough, operation: 'happier' });
}

export function buildRemoteStackOperationCommand(target, { stackName, runtimeMode = 'source', passthrough = [], operation, quiet = false }) {
  if (!['happier', 'daemon', 'build', 'auth', 'server-readiness', 'server-data-check'].includes(operation)) throw new Error('[dev-targets] unsupported remote Stack operation');
  const invocation = { ...resolveRemoteStackStatePaths(target, { stackName, runtimeMode }), runtimeMode,
    controlComponent: ['happier', 'daemon', 'auth'].includes(operation) ? 'daemon' : 'server' };
  const quote = target.platform === 'windows' ? powershellQuote : posixQuote;
  const command = operation === 'server-readiness'
    ? remoteStackLauncher(invocation, { scriptPath: './apps/stack/scripts/utils/server/readiness_probe.mjs' })
    : operation === 'server-data-check'
      ? remoteStackLauncher(invocation, { scriptPath: './apps/stack/scripts/utils/dev_targets/retained_server_data.mjs' })
      : `${remoteStackLauncher(invocation, { quiet })} stack ${operation} ${quote(invocation.stackName)}`;
  if (target.platform === 'windows') {
    return wrapRemoteScript(target, [
      ...buildWindowsRemoteStackPrelude(target, invocation),
      "$env:HAPPIER_DEV_TARGET_EXECUTION = '1'",
      `${command} ${passthrough.map(quote).join(' ')}`,
      'exit $LASTEXITCODE',
    ].join('; '));
  }
  return wrapRemoteScript(target, [
    ...buildPosixRemoteStackPrelude(target, invocation),
    'export HAPPIER_DEV_TARGET_EXECUTION=1',
    `exec ${command} ${passthrough.map(quote).join(' ')}`,
  ].join('; '));
}

export function buildRemoteDaemonCommand(target, { serverUrl, activeServerId, stackName }) {
  return buildRemoteStackCommand(target, {
    services: { server: false, expo: false, daemon: true },
    serverUrl,
    activeServerId,
    stackName,
  });
}

export function buildRemoteForwardProbeCommand(target, { remoteServerPort }) {
  const port = Math.trunc(Number(remoteServerPort));
  if (target.platform === 'windows') {
    return wrapRemoteScript(
      target,
      [
        '$ErrorActionPreference = "Stop"',
        '$client = [System.Net.Sockets.TcpClient]::new()',
        `try { $client.Connect('127.0.0.1', ${port}) } finally { $client.Dispose() }`,
      ].join('; '),
    );
  }
  return wrapRemoteScript(
    target,
    [
      'set -euo pipefail',
      `exec 3<>/dev/tcp/127.0.0.1/${port}`,
      'exec 3>&-',
    ].join('; '),
  );
}

export function buildRemoteDaemonReadinessProbeCommand(target, { stackName, runtimeMode = 'source' }) {
  const { activeServerId, cliHomeDir, stackBaseDir } = resolveRemoteStackStatePaths(target, { stackName, runtimeMode });
  const pathApi = target.platform === 'windows' ? win32 : posix;
  const expression = [
    '(async () => {',
    ...remoteStackControlImports(target, { stackBaseDir, runtimeMode, controlComponent: 'daemon' }),
    "const { readDaemonReadiness } = await importStackControl('apps/stack/scripts/utils/dev_targets/daemon_readiness.mjs');",
    ...(runtimeMode === 'source-snapshot' ? [
      "const { readStackRuntimeStateFile } = await importStackControl('apps/stack/scripts/utils/stack/runtime_state.mjs');",
      `const runtime = await readStackRuntimeStateFile(${JSON.stringify(pathApi.join(stackBaseDir, 'stack.runtime.json'))});`,
    ] : []),
    `const readiness = await readDaemonReadiness({ cliHomeDir: ${JSON.stringify(cliHomeDir)}, activeServerId: ${JSON.stringify(activeServerId)}${runtimeMode === 'source-snapshot' ? ', sourceRuntimeIdentity: runtime?.sourceRuntimeIdentities?.daemon ?? {}' : ''} });`,
    'process.stdout.write(JSON.stringify(readiness));',
    "process.exit(readiness.state === 'running' ? 0 : readiness.state === 'sign-in-required' ? 2 : 1);",
    '})().catch(() => process.exit(1));',
  ].join('\n');
  return buildRemoteStackInlineCommand(target, runtimeMode, expression);
}

// Persistent listeners follow their owner's lifetime. A controller/network
// stall must not retire them on a 45-second silence deadline, but a forward to
// a dead or rebooted host must end instead of holding dead listeners forever.
const FORWARD_SSH_SERVER_ALIVE = LONG_LIVED_SSH_SERVER_ALIVE;

export function buildSshTunnelArgs(
  target,
  { localServerPort, remoteServerPort, sshArgs = [] },
) {
  // Forward listeners belong to this process. A multiplexed -N request installs
  // them on the persistent master and exits, losing per-Stack stop custody.
  return [
    '-T',
    '-o',
    'ControlMaster=no',
    '-o',
    'ControlPath=none',
    ...sshArgs,
    '-o',
    'BatchMode=yes',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    `ServerAliveInterval=${FORWARD_SSH_SERVER_ALIVE.intervalSeconds}`,
    '-o',
    `ServerAliveCountMax=${FORWARD_SSH_SERVER_ALIVE.countMax}`,
    '-N',
    '-R',
    `127.0.0.1:${remoteServerPort}:127.0.0.1:${localServerPort}`,
    target.ssh,
  ];
}

function formatSshForward(forward) {
  const direction = forward?.direction;
  if (direction !== 'local' && direction !== 'reverse' && direction !== 'reverse-dynamic') {
    throw new Error('[dev-targets] SSH forward direction must be local, reverse or reverse-dynamic');
  }
  const listenHost = String(forward.listenHost ?? '127.0.0.1').trim();
  const targetHost = String(forward.targetHost ?? '127.0.0.1').trim();
  if (!/^[A-Za-z0-9.:[\]-]+$/.test(listenHost) || !/^[A-Za-z0-9.:[\]-]+$/.test(targetHost)) {
    throw new Error('[dev-targets] invalid SSH forward host');
  }
  // OpenSSH treats `0.0.0.0` as IPv4-only, while `*` is its native dual-stack
  // wildcard. LAN-exposed local forwards (notably remote Metro) must remain
  // reachable when a device resolves this Mac through IPv6/Tailscale.
  const effectiveListenHost = direction === 'local' && listenHost === '0.0.0.0'
    ? '*'
    : listenHost;
  const listenPort = requireServicePort(forward.listenPort, 'SSH forward listen port');
  if (direction === 'reverse-dynamic') {
    return { flag: '-R', specification: `${effectiveListenHost}:${listenPort}` };
  }
  const targetPort = requireServicePort(forward.targetPort, 'SSH forward target port');
  return {
    flag: direction === 'local' ? '-L' : '-R',
    specification: `${effectiveListenHost}:${listenPort}:${targetHost}:${targetPort}`,
  };
}

export function buildSshForwardArgs(target, { forwards, sshArgs = [], observeReadiness = false } = {}) {
  if (!Array.isArray(forwards) || forwards.length === 0) {
    throw new Error('[dev-targets] at least one SSH forward is required');
  }
  // Keep browser SOCKS/CDP and service listeners under their foreground owner;
  // killing a multiplex client cannot retire master-owned forward listeners.
  return [
    ...(observeReadiness ? ['-v'] : []),
    '-T',
    '-o',
    'ControlMaster=no',
    '-o',
    'ControlPath=none',
    ...sshArgs,
    '-o',
    'BatchMode=yes',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    `ServerAliveInterval=${FORWARD_SSH_SERVER_ALIVE.intervalSeconds}`,
    '-o',
    `ServerAliveCountMax=${FORWARD_SSH_SERVER_ALIVE.countMax}`,
    ...forwards.flatMap((forward) => {
      const formatted = formatSshForward(forward);
      return [formatted.flag, formatted.specification];
    }),
    '-N',
    target.ssh,
  ];
}

// A transient stall must not expire admitted work, but a dead or rebooted
// worker must end it: without probes an idle client never learns the peer is
// gone and its custody lifeline never closes (linux1, 2026-11-17).
const PAYLOAD_SSH_SERVER_ALIVE = LONG_LIVED_SSH_SERVER_ALIVE;

// The native placement owner emits NUL-separated configuration fields. No
// projected availability participates in the endpoint list.
export function parseExecutionWorkerConnections(output, { resourceFloors, endpoints } = {}) {
  const fields = output.split('\0');
  const fieldCount = endpoints ? 8 : resourceFloors ? 7 : 6;
  const connections = new Map();
  for (let i = 0; i + fieldCount <= fields.length - 1; i += fieldCount) {
    const [name, alias, config, cliHomeDir, remotePath, role, diskFloor, executorRepoDir] = fields.slice(i, i + fieldCount);
    const hostDiskFloorBytes = endpoints && diskFloor === '' ? undefined : Number(diskFloor);
    if (!name || !alias || !config || !cliHomeDir) continue;
    if ((resourceFloors || endpoints) && hostDiskFloorBytes !== undefined
      && (!/^\d+$/u.test(diskFloor ?? '') || !Number.isSafeInteger(hostDiskFloorBytes))) continue;
    if (endpoints && !posix.isAbsolute(executorRepoDir)) continue;
    connections.set(name, { alias, config, cliHomeDir,
      ...((resourceFloors || endpoints) && hostDiskFloorBytes !== undefined ? { hostDiskFloorBytes } : {}),
      ...(endpoints && role === 'focused-primary' ? { focusedPrimary: true } : {}),
      ...(endpoints && role.startsWith('focused-slots:') ? { focusedSlots: Number(role.slice('focused-slots:'.length)) } : {}),
      ...(endpoints ? { executorRepoDir } : {}), remotePath: remotePath.split(':').filter(Boolean) });
  }
  return connections;
}

export function buildSshWorkerArgs(
  target,
  { remoteCommand, sshArgs = [], tty = target.platform !== 'windows' },
) {
  // Runtime observation and command custody can hold a session for the whole
  // worker lifetime. Other lanes must not exhaust its shared master's slots.
  return [
    tty ? '-tt' : '-T',
    '-o',
    'ControlMaster=no',
    '-o',
    'ControlPath=none',
    ...sshArgs,
    '-o',
    'BatchMode=yes',
    '-o',
    `ServerAliveInterval=${PAYLOAD_SSH_SERVER_ALIVE.intervalSeconds}`,
    '-o',
    `ServerAliveCountMax=${PAYLOAD_SSH_SERVER_ALIVE.countMax}`,
    target.ssh,
    remoteCommand,
  ];
}

export async function runRemoteCommandPolicyCli(argv = process.argv.slice(2)) {
  const args = [...argv];
  // Shell consumers eval or parse this result. They read it from its own
  // descriptor (--output-fd=3 with 3>&1 1>&2), so anything this process or a
  // dependency prints on stdout stays plain output instead of shell code.
  let output = text => process.stdout.write(text);
  if (args[0]?.startsWith('--output-fd=')) {
    const fd = Number(args.shift().slice('--output-fd='.length));
    output = text => writeSync(fd, text);
  }
  if (args[0] === '--local-test-selection') {
    const selection = await resolveLocalTestSelection(args.slice(3), { repoRoot: args[1], cwd: args[2] });
    output(selection.files ? selection.files.join('\n') + '\n' : selection.refusal + '\n');
    return selection.files ? 0 : 1;
  }
  if (args[0] === '--workspace-locks') {
    output(JSON.stringify(resolveCommandWorkspaceLocks({ workspaceLock: args[2], bootstrap: args[3], validation: args[4], commandClass: args[5] }, args[1])));
    return 0;
  }
  const sourceTestTools = args[0] === '--source-test-tools';
  const vitestPolicy = args[0] === '--vitest-policy';
  const selfPublishing = args[0] === '--self-publishing';
  const publisherPolicy = args[0] === '--publisher-policy';
  const packagePolicy = args[0] === '--package-policy';
  const binaryCwd = args[0] === '--binary-cwd';
  if (sourceTestTools || vitestPolicy || selfPublishing || publisherPolicy || packagePolicy || binaryCwd) args.shift();
  const [repoRoot, cwd, ...commandArgs] = args;
  try {
    if (binaryCwd) {
      const context = normalizeCommandArguments(commandArgs, cwd, repoRoot).binaryContext;
      if (!context) throw new Error('expected a package binary invocation');
      const directory = await resolveCommandPackageDirectory(context, repoRoot);
      output((directory ?? context.cwd) + '\n');
      return 0;
    }
    if (sourceTestTools) {
      output(resolveSourceTestRequiredTools(repoRoot, cwd, commandArgs[0] ?? '') + '\n');
      return 0;
    }
    if (vitestPolicy || packagePolicy) {
      const policy = await resolvePackageCommandPolicy(commandArgs, { repoRoot, cwd });
      // Only the original argv can select a config. A script alias may have
      // inherited its runner's preparation policy but still change its root.
      const directory = normalizeCommandPath(isAbsolute(cwd) ? relative(repoRoot, cwd) : cwd);
      policy.vitestConfig = resolveDirectVitestConfig(commandArgs, policy.component, directory) ?? '';
      output(Object.entries(policy).map(([key, value]) => `policy_${key}=${posixQuote(value)}`).join('\n') + '\n');
      return 0;
    }
    if (publisherPolicy) {
      const policy = await resolveCommandPublisherPolicy(commandArgs, { repoRoot, cwd });
      output(`${policy.selfPublisher} ${policy.heavyClass || '-'} ${policy.requiredTools || '-'}\n`);
      return 0;
    }
    const probe = selfPublishing ? isSelfPublishingPackageCommand : isSelfDispatchingPackageCommand;
    return await probe(commandArgs, { repoRoot, cwd }) ? 0 : 1;
  } catch (error) {
    const message = error.code === 'HSTACK_RAW_PROJECT_TYPECHECK_REFUSED' ? error.message
      : `[command-policy] package ownership probe failed: ${error.message}`;
    process.stderr.write(`${message}\n`);
    return 2;
  }
}
// No top-level await: policy resolution lazily imports modules that import
// this one back, and awaiting here would deadlock that cycle (Node exit 13).
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  runRemoteCommandPolicyCli().then((code) => { process.exitCode = code; });
}
