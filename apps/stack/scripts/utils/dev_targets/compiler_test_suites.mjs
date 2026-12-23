import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveVitestForwardArgs } from '../../../../../scripts/testing/vitestForwardArgs.mjs';
import { withDependencyConsumption } from '../proc/dependency_refresh.mjs';
import { VITEST_HEARTBEAT_RUNNER } from './command_resources.mjs';

// Evidence-backed compiler consumers shared by both command dispatchers.
export const COMPILER_NATIVE_TEST_FILES = Object.freeze([
    'packages/plugin-sdk/scripts/apiSurfaceCli.test.mjs',
    'packages/plugin-sdk/scripts/apiSurface.test.mjs',
    'scripts/workspaces/firstPartyDeclarationIdentity.test.mjs',
    'scripts/workspaces/buildTypeScriptPackageDist.test.mjs',
    'scripts/workspaces/resolveTypeScriptCliInvocation.test.mjs',
    'scripts/workspaces/typecheckTouched.test.mjs',
    'scripts/workspaces/deriveTypecheckProjects.test.mjs',
    'scripts/workspaces/workspaceOutputScriptArgs.test.mjs',
    'scripts/workspaces/ensureWorkspacePackagesBuilt.test.mjs',
    'scripts/codemods/zod-mini/index.test.mjs',
    'scripts/codemods/zod-mini/transformContexts.test.mjs',
    'apps/ui/scripts/generateBundledPluginUiArtifacts.test.mjs',
    'packages/plugin-sdk/scripts/publicDeclarationReport.test.mjs',
    'packages/plugin-sdk/scripts/generateActionTypeMap.test.mjs',
    'packages/plugin-sdk/scripts/generateActionTypeMap.placement.test.mjs',
    'packages/plugin-sdk/scripts/projectCatalogMetadata.test.mjs',
    'packages/sdk/scripts/generateActions.test.mjs',
  ]);

const cliIntegrationCompilerFiles = ['src/plugins/scaffold/scaffold.integration.test.ts'];

export const COMPILER_TEST_SUITES = Object.freeze([
    { component: 'packages/plugin-sdk', configs: ['vitest.config.ts', 'vitest.source.config.ts', 'vitest.external-fixture.config.ts', 'vitest.facade-current.config.ts'], compilerFiles: [
      'src/settings/projections.test.ts', 'src/declarationClosureIdentity.test.ts',
      'src/featureProtocolPackagePolicy.test.ts', 'src/providers/projections.test.ts',
      'src/agentRuntime/projections.test.ts', 'src/registration/staticRegistrationSnapshots.contract.test.ts',
      'src/index.settings.test.ts', 'src/definePlugin.externalFixture.test.ts',
      'src/publicDeclarations.externalFixture.test.ts',
      'src/testing/uiHost.test.ts', 'src/mcp/projections.test.ts',
      'src/coreDomainProjections.test.ts', 'src/scm/projections.test.ts',
      'src/normalSurfaceContract.test.ts', 'src/connected-accounts/projections.test.ts',
      'src/voice/projections.test.ts', 'src/examples/publicAuthoringExamples.test.ts',
      'src/mcpResourcesSourceProjection.test.ts',
    ] },
    { component: 'packages/plugin-sdk', configs: ['vitest.declaration-closure.config.ts'], compilerFiles: ['src/declarationClosureIdentity.test.ts'] },
    { component: 'packages/protocol', configs: ['vitest.config.ts', '../../vitest.config.ts'], compilerFiles: [
      'src/voice/realtime/agentSession.test.ts', 'src/plugins/availability/declarationFootprint.test.ts',
      'src/browser/automation/locators.test.ts', 'src/plugins/contributions/ui/destinationBindings.test.ts',
    ] },
    { component: 'packages/cli-common', configs: ['vitest.config.ts'], compilerFiles: ['src/componentArtifacts/finalizeRuntimeArtifactPayload.test.ts'] },
    { component: 'packages/channels-protocol', configs: ['vitest.config.ts'], compilerFiles: ['src/sdkSchemaClosure.test.ts'] },
    { component: 'packages/triage-protocol', configs: ['vitest.config.ts'], compilerSetup: true, compilerFiles: ['src/sdkSchemaClosure.test.ts'] },
    { component: 'apps/ui', configs: ['vitest.config.ts'], compilerFiles: [
      'sources/text/declarationEmission.test.ts', 'sources/components/settings/embeds/snippets.test.ts',
    ] },
    { component: 'apps/cli', configs: ['vitest.config.ts', 'vitest.inMemory.config.ts'], compilerFiles: [
      'scripts/build.test.ts', 'scripts/build-owned/bundledPlugins/agentUi.test.ts',
      'scripts/build-owned/generateBundledPluginEntries.test.ts',
    ] },
    { component: 'apps/cli', configs: ['vitest.source.integration.config.ts'], compilerFiles: cliIntegrationCompilerFiles },
    { component: 'apps/cli', configs: ['vitest.integration.config.ts'], compilerSetup: true, compilerFiles: cliIntegrationCompilerFiles },
  ].map(suite => Object.freeze({ ...suite, configs: Object.freeze(suite.configs), compilerFiles: Object.freeze(suite.compilerFiles) })));

// Placed-Session tests that read the Session target artifacts (the Linux musl
// holders and target custody helpers). Other source CLI selections prepare
// only this Machine's artifacts. A test missing here refuses stale artifacts
// itself (`assertSessionTargetArtifactsCurrent`), so an omission fails loudly.
export const SESSION_TARGET_TEST_FILES = Object.freeze({
    'apps/cli': Object.freeze(['src/subprocess/supervision/sessionHolder.target.test.ts']),
    'packages/tests': Object.freeze(['suites/core-e2e/machines.sandboxJourneys.composed.slow.e2e.test.ts']),
  });

/** Vitest selects a file when a filter is a substring of its path (or an absolute prefix of it). */
function selectsAnyFile(files, filters, packageRoot) {
  return files.some(file => {
    const path = `${packageRoot}/${file}`;
    return filters.some(value => {
      const absolute = /^(?:\/|[a-z]:\/)/iu.test(value);
      if (absolute && path.startsWith(value)) return true;
      const relativeFilter = posix.relative(packageRoot, absolute ? value : posix.join(packageRoot, value))
        + (value.endsWith('/') ? '/' : '');
      return file.toLocaleLowerCase().includes(value.toLocaleLowerCase())
        || file.toLocaleLowerCase().includes(relativeFilter.toLocaleLowerCase());
    });
  });
}

export function selectsDefaultCompilerTest(component, filters, packageRoot) {
  return COMPILER_TEST_SUITES.some(suite => suite.component === component && suite.configs.includes('vitest.config.ts')
    && (suite.compilerSetup || selectsAnyFile(suite.compilerFiles, filters, packageRoot)));
}

export function sourceTestNativeScope(component, filters, packageRoot) {
  const targets = SESSION_TARGET_TEST_FILES[component];
  if (targets && filters.length && !selectsAnyFile(targets, filters, packageRoot)) return 'host-native';
}

const requireVitest = createRequire(new URL('../../../../../apps/ui/package.json', import.meta.url));
export async function refineCompilerSuiteSelection(policy, facts, repoRoot, skipCompilerSetup = false) {
  if (facts.admissionWrapper === '1') return;
  const focusedSource = policy.kind === 'source-test' && policy.workerTool === 'vitest'
    && policy.heavyClass === 'validation';
  if (policy.compilerSuite !== '1' && !focusedSource) return;
  const suite = COMPILER_TEST_SUITES.find(candidate =>
    candidate.component === facts.component && candidate.configs.includes(facts.config));
  if (!focusedSource && (!suite || (suite.compilerSetup && !skipCompilerSetup))) return;
  const filters = await readVitestFileFilters(facts);
  if (!filters.length) return;
  const packageRoot = posix.join(repoRoot.replaceAll('\\', '/'), facts.component);
  if (policy.kind === 'source-test' && !policy.preparationScope) {
    const scope = sourceTestNativeScope(facts.component, filters, packageRoot);
    if (scope) policy.preparationScope = scope;
  }
  const selectedCompiler = Boolean(suite) && selectsAnyFile(suite.compilerFiles, filters, packageRoot);
  if (policy.compilerSuite === '1' && !selectedCompiler) {
    policy.heavyClass = 'validation';
    policy.localCompile = '0';
  }
  // Owner ruling 2026-11-16 ("small suites local"): an explicit selection of
  // up to ten existing test files is focused in every package. Directories,
  // missing files, larger selections and the composed heartbeat runner keep their suite class.
  if (policy.kind === 'source-test' && policy.workerTool === 'vitest' && policy.heavyClass === 'validation'
    && facts.entryRepositoryPath !== VITEST_HEARTBEAT_RUNNER
    && filters.length <= FOCUSED_TEST_FILE_LIMIT
    && filters.every(filter => /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(filter)
      && existsSync(resolve(repoRoot, facts.component, filter)))) {
    policy.heavyClass = FOCUSED_TEST_CLASS_BY_COMPONENT[facts.component] ?? 'focused-validation';
  }
}

const FOCUSED_TEST_FILE_LIMIT = 10;
// UI and CLI files peak above the utility calibration; see command_resources.mjs.
const FOCUSED_TEST_CLASS_BY_COMPONENT = Object.freeze({
  'apps/ui': 'focused-validation-ui', 'apps/cli': 'focused-validation-cli',
});

async function readVitestFileFilters(facts) {
  let args = facts.vitestArguments;
  if (facts.entry === 'runVitestShards.mjs' && facts.component === 'apps/cli') {
    args = resolveVitestForwardArgs(['node', facts.entry, ...args]);
  }
  if (!args.length) return [];
  // Vitest loads from this process's tooling checkout. The command being
  // classified can carry a different environment and dependency custody.
  return await withDependencyConsumption({ installDir: fileURLToPath(new URL('../../../../../', import.meta.url)) }, async () => {
    // Preserve ESM loading: the source-runtime loader cannot require Vitest's
    // import-only dependency graph. Hold consumption through module evaluation.
    const { parseCLI } = await import(pathToFileURL(requireVitest.resolve('vitest/node')).href);
    // Vitest owns option parsing: option values are never file selections.
    try {
      const { filter } = parseCLI(['vitest', ...(args[0] === 'run' ? args : ['run', ...args])]);
      return filter.map(value => String(value).replaceAll('\\', '/').replace(/:\d+(?::\d+)?$/u, ''));
    } catch {
      // Failed inspection cannot earn a smaller reservation. Let Vitest report
      // invalid options when the actual command runs.
      return [];
    }
  });
}
