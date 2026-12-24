import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { admissionArrival } from '../../../apps/stack/scripts/utils/proc/admission_client.mjs';
import { FOCUSED_TEST_ADMISSION_CLASSES, focusedCheckoutSeedDiskBytes, supportsFocusedTestTools } from '../../../apps/stack/scripts/utils/dev_targets/command_resources.mjs';
import { selectsDefaultCompilerTest, sourceTestNativeScope } from '../../../apps/stack/scripts/utils/dev_targets/compiler_test_suites.mjs';
import { CLI_IN_MEMORY_VITEST_CONFIG, CLI_SOURCE_ONLY_PREPARATION, CLI_SOURCE_ONLY_TESTS_ENV, isCliSourceOnlyTestPath } from '../../../apps/cli/scripts/vitestPreparation.mjs';
import { authoredTestPreparation, nativeTestRequiredToolsDeclaration } from '../../../apps/stack/scripts/utils/fs/nativeTestInputs.mjs';
import { allocateRegisteredScratch, removeRegisteredScratch } from '../../../apps/stack/scripts/utils/dev_targets/registered_scratch.mjs';
import { directVitestSelection, isDirectVitestCommand, largestHeavyweightClass, parseRequiredToolsDeclaration, resolveExactTreeRunnerPlacement,
  resolvePackageCommandPolicy } from '../../../apps/stack/scripts/utils/dev_targets/remote_commands.mjs';
import { exactTestFailureKey } from './exactTreeVerdict.mjs';
import { CLI_INTEGRATION_RE, TEST_FILE_RE } from './testFileNames.mjs';

const CLI_PREPARATION_POLICY = 'apps/stack/scripts/utils/dev_targets/compiler_test_suites.mjs';
const CLI_UNIT_SETUP = 'src/test-setup.unit.ts';
const CLI_SOURCE_ONLY_PREPARATION_INPUTS = [
  'apps/cli/vitest.config.ts', `apps/cli/${CLI_IN_MEMORY_VITEST_CONFIG}`,
  'apps/stack/scripts/utils/dev_targets/remote_validation_workspace.mjs',
  'apps/cli/scripts/vitestPreparation.mjs',
];
export const CLI_UNIT_VITEST_CONFIG = 'vitest.config.ts';
export const CLI_SOURCE_INTEGRATION_VITEST_CONFIG = 'vitest.source.integration.config.ts';
const toolingRoot = fileURLToPath(new URL('../../../', import.meta.url));

function staleFrame(id) {
  if (!/^[a-f0-9-]+$/.test(id)) throw new Error('Invalid exact request id');
  return resolve(tmpdir(), `exact-tree-${id}.stale.json`);
}

// Compare caller inputs on both sides. The launcher regenerates install,
// selection and baseline metadata from the same trees and command on retry.
// The command names the test files too, so a quick-slot form equals the queued form of the same request.
function staleInput({ revisionInstalls, focusedTestTrees, literalTests, tests, focusedWorktree, cliTestPreparations, baseline, ...input }) {
  return input;
}

// Keep only the refused input. Never restore old placement, tooling or grants.
export function retainStaleSubmission({ id, repo, request, submittedAt, arrivedAt }) {
  const frame = { repo, request: staleInput(request), submittedAt, arrivedAt };
  writeFileSync(staleFrame(id), JSON.stringify(frame), { flag: 'wx', mode: 0o600 });
}

export function staleLauncherError({ id, repo, request, submittedAt, arrivedAt }, { cause, canRetainArrival = true } = {}) {
  const reason = cause ? ` ${cause.message}.` : '';
  let message = `stale-launcher:${reason} resubmit once with the current primary runExactTree.mjs`;
  if (canRetainArrival && id && submittedAt && !request.queueFirst) {
    try {
      retainStaleSubmission({ id, repo, request, submittedAt, arrivedAt });
      message += ` --retry-stale=${id} followed by the identical original arguments`;
    } catch (error) {
      console.error(`[exact-tree] cannot retain arrival: ${error.message}`);
    }
  }
  return Object.assign(new Error(message, { cause }), { code: 'stale-launcher' });
}

export function takeStaleArrival(id, repo, request) {
  const file = staleFrame(id);
  const original = JSON.parse(readFileSync(file, 'utf8'));
  const retained = staleInput(original.request);
  const retried = JSON.parse(JSON.stringify(staleInput(request)));
  // An older launcher retained the same authored command with implicit Go,
  // before the source-only plan wrapped that command with its Vitest config.
  const previousCliInput = request.cliTestPreparations?.[request.green]?.scope === CLI_SOURCE_ONLY_PREPARATION
    ? { ...retried, command: readExactTreeCommand(request.command).argv.slice(0, -2), requiredTools: 'go' }
    : undefined;
  if (repo !== original.repo || (!isDeepStrictEqual(retained, retried) && !isDeepStrictEqual(retained, previousCliInput))) {
    throw new Error('A stale launcher replacement requires an identical exact request');
  }
  // Only the caller that removes the frame can carry its arrival.
  unlinkSync(file);
  return admissionArrival({ HAPPIER_COMMIT_GATE_ARRIVED_AT: original.arrivedAt ?? original.submittedAt });
}

const options = {
  base: { type: 'string' },
  repo: { type: 'string' },
  component: { type: 'string' },
  'windows-target': { type: 'string' },
  class: { type: 'string' },
  'required-tools': { type: 'string', multiple: true, default: [] },
  'queue-first': { type: 'boolean' },
  'seed-focused-checkout': { type: 'boolean' },
  'seed-focused-checkouts': { type: 'string' },
  'server-source': { type: 'boolean' },
  'measure-cli-compiler-memory': { type: 'boolean' },
  patch: { type: 'string', multiple: true, default: [] },
  'red-patch': { type: 'string', multiple: true, default: [] },
  'expect-red-error': { type: 'string', multiple: true, default: [] },
  red: { type: 'boolean' },
  test: { type: 'string', multiple: true, default: [] },
};

function relativePath(path) {
  return path && !isAbsolute(path) && !path.includes('\\') &&
    path.split('/').every(part => part && part !== '.' && part !== '..');
}

export function exactLiteralTestPaths(selection) {
  const filters = selection?.filters.map(file => posix.normalize(file)) ?? [];
  if (filters.length > 0 && filters.every(file => relativePath(file) && TEST_FILE_RE.test(file) && !/[*?{}]/u.test(file))) {
    return filters;
  }
}

function parseRedErrorExpectations({ declarations, paired, tests, command, cwd }) {
  const invalid = detail => Object.assign(new Error(`--expect-red-error ${detail}`), { code: 'exact-tree-invalid-red-expectation' });
  if (!paired || (!tests.length && !isDirectVitestCommand(readExactTreeCommand(command).argv, cwd))) {
    throw invalid('requires --red or --red-patch and a direct Vitest test selection');
  }
  const named = new Set();
  return declarations.map(declaration => {
    let value;
    try { value = JSON.parse(declaration); }
    catch { throw invalid('requires a JSON object with file, name, message and optional project'); }
    const { file, name, message, project = '' } = value ?? {};
    if (typeof file !== 'string' || !relativePath(file) || !TEST_FILE_RE.test(file)
      || (tests.length && !tests.includes(file)) || typeof name !== 'string' || !name.trim()
      || typeof message !== 'string' || !message.trim() || typeof project !== 'string') {
      throw invalid('requires a selected test file, full case name and exact error message');
    }
    const key = exactTestFailureKey(file, project, name);
    if (named.has(key)) throw invalid('accepts one error declaration per test case');
    named.add(key);
    return { file, project, name, message };
  });
}

function assertServerUnitTestSelection(git, tree, tests) {
  // Read the same static exclusions that the Server unit config imports.
  // Older trees without this file still get Vitest's worker-side execution check.
  const path = 'apps/server/vitest.unit.excludes.json';
  const object = git(['ls-tree', '--object-only', tree, '--', path]);
  if (!object) return;
  const excludes = JSON.parse(git(['cat-file', 'blob', object]));
  if (!Array.isArray(excludes) || !excludes.every(pattern => typeof pattern === 'string')) {
    throw new Error(`Invalid Server unit exclusions in ${tree}`);
  }
  const excluded = tests.find(file => excludes.some(pattern => posix.matchesGlob(file, pattern)));
  if (excluded) {
    throw Object.assign(new Error(`Server unit config excludes ${excluded} in ${tree}. Select its Vitest config with -- command args.`),
      { code: 'exact-tree-test-file-excluded' });
  }
}

function exactTestFileRows(git, tree, paths) {
  return git(['--literal-pathspecs', 'ls-tree', '-r', '-z', tree, '--', ...paths]).split('\0');
}

function exactTestFilePaths(rows) {
  return new Set(rows.filter(row => /^\d+ blob /u.test(row)).map(row => row.slice(row.indexOf('\t') + 1)));
}

function inspectExactTestFiles(git, { tree, component, tests, config, includePackage }) {
  const paths = tests.map(file => posix.join(component, file));
  const packagePath = includePackage && posix.join(component, 'package.json');
  const configPath = config && posix.join(component, config);
  const rows = exactTestFileRows(git, tree, [...paths, packagePath, configPath].filter(Boolean));
  const files = exactTestFilePaths(rows);
  if (configPath && !files.has(configPath)) throw new Error(`Vitest config ${configPath} is absent from ${tree}`);
  const missing = paths.find(path => !files.has(path));
  if (missing) throw Object.assign(new Error(`Test file ${missing} is absent from ${tree}`), { code: 'exact-tree-test-file-missing' });
  // Git also stores symlinks as blobs. Their names need not identify the test Vitest loads.
  const regular = exactTestFilePaths(rows.filter(row => row.startsWith('100')));
  return { regularFiles: paths.every(path => regular.has(path) && TEST_FILE_RE.test(path)),
    regularPackage: regular.has(packagePath) && (!configPath || regular.has(configPath)) };
}

export function exactTestFilesAreRegular(git, selection) {
  return inspectExactTestFiles(git, selection).regularFiles;
}

function cliHostPreparationInputs(git, tests) {
  const configs = [CLI_UNIT_VITEST_CONFIG];
  if (tests.some(file => CLI_INTEGRATION_RE.test(file))) configs.push(CLI_SOURCE_INTEGRATION_VITEST_CONFIG);
  const paths = [CLI_PREPARATION_POLICY, ...configs.map(file => `apps/cli/${file}`),
    `apps/cli/${CLI_UNIT_SETUP}`, 'apps/cli/src/test-setup.ts'];
  if (configs.length > 1) paths.push('apps/cli/vitest.integration.config.ts');
  try {
    // Keep this proof tied to the source setups the coordinating runner owns.
    // A changed or unavailable setup keeps the ordinary worker reservation.
    const readCli = path => readFileSync(join(toolingRoot, 'apps/cli', path), 'utf8');
    if (!configs.every(file => /(?:^|\n)\s*globalSetup: \['\.\/src\/test-setup\.unit\.ts'\],/u.test(readCli(file)))
        || !/^import \{ setup \} from '\.\/test-setup'\s+export default async function globalSetup\(\) \{\s+await setup\(\{ buildMode: 'none' \}\)\s+\}\s*$/u.test(readCli(CLI_UNIT_SETUP))) {
      return undefined;
    }
    return cliPreparationInputIdentities(git, paths);
  } catch (error) {
    if (error.code !== 'ENOENT' && typeof error.status !== 'number') throw error;
    return undefined;
  }
}

function cliPreparationInputIdentities(git, paths) {
  const files = paths.map(path => join(toolingRoot, path));
  const hashes = git(['hash-object', '--no-filters', '--', ...files]).split('\n');
  return new Map(paths.map((path, index) => [path, hashes[index]]));
}

function hasCliPreparationInputs(git, tree, inputs) {
  if (!inputs) return false;
  const entries = git(['ls-tree', '-r', '-z', tree, '--', ...inputs.keys()]).split('\0').filter(Boolean);
  return entries.length === inputs.size && entries.every(entry => {
    const [metadata, path] = entry.split('\t');
    const [mode, type, hash] = metadata.split(' ');
    return mode.startsWith('100') && type === 'blob' && inputs.get(path) === hash;
  });
}

function cliSourceOnlyArguments(command, declaredTools, direct, files) {
  if (declaredTools.length || direct?.config || !files?.every(isCliSourceOnlyTestPath)) return false;
  const prefix = ['pnpm', 'exec', 'vitest', 'run'];
  if (!prefix.every((arg, index) => command[index] === arg)) return false;
  const indices = new Set(direct.indices);
  return command.slice(prefix.length).every((arg, index) => indices.has(index + prefix.length) || /^--maxWorkers=\d+$/u.test(arg));
}

function hasCliSourceOnlyPreparation(git, tree, files) {
  if (!files.every(file => {
    const source = git(['cat-file', 'blob', `${tree}:apps/cli/${file}`], { trimOutput: false });
    return authoredTestPreparation(source) === 'source' && !nativeTestRequiredToolsDeclaration(source);
  })) return false;
  try {
    return hasCliPreparationInputs(git, tree, cliPreparationInputIdentities(git, CLI_SOURCE_ONLY_PREPARATION_INPUTS));
  } catch (error) {
    if (error.code === 'ENOENT' || typeof error.status === 'number') return false;
    throw error;
  }
}

// The raw source recipe uses env assignments ahead of the Vitest runner.
export function readExactTreeCommand(command) {
  if (basename(command[0] ?? '') !== 'env') return { argv: command, environment: {} };
  const environment = {};
  let index = 1;
  for (; index < command.length; index += 1) {
    const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/su.exec(command[index]);
    if (!assignment) break;
    environment[assignment[1]] = assignment[2];
  }
  return { argv: command.slice(index), environment };
}

// The comparison includes the whole tree because a path elsewhere can change module resolution.
export function exactTreeLayoutDiff(red, green) {
  return ['diff', '--quiet', '--no-ext-diff', '--no-renames', '--diff-filter=ADT', red, green, '--'];
}

export function exactTreeLayoutChanged(status) {
  if (status !== 0 && status !== 1) throw new Error(`Could not compare exact tree path layout (Git exit ${status})`);
  return status === 1;
}

function exactGitEnv() {
  const env = { ...process.env };
  for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete env[name];
  return env;
}

function exactGitAt(folder, env = exactGitEnv()) {
  return (args, { trimOutput = true, ...settings } = {}) => {
    const output = execFileSync('git', args, { cwd: folder, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...settings });
    return trimOutput ? output.trim() : output;
  };
}

export function prepareExactTreeInput(cwd, argv) {
  const separator = argv.indexOf('--');
  const { values, tokens } = parseArgs({ options, tokens: true, args: separator < 0 ? argv : argv.slice(0, separator) });
  const seedCount = values['seed-focused-checkouts'];
  const seedFocusedCheckoutCount = seedCount === undefined ? undefined : Number(seedCount);
  if (seedCount !== undefined && (!/^\d+$/u.test(seedCount) || !focusedCheckoutSeedDiskBytes(seedFocusedCheckoutCount)
    || values['seed-focused-checkout'])) {
    throw Object.assign(new Error('Provide one seed option with a positive checkout count that can be reserved'),
      { code: 'exact-tree-invalid-seed-count' });
  }
  const command = separator < 0 ? [] : argv.slice(separator + 1);
  const declaredTools = values['required-tools'].flatMap(parseRequiredToolsDeclaration);
  const named = values.test;
  if (!values.base || Boolean(command.length) === Boolean(named.length) || !named.every(path => relativePath(path) && !path.startsWith('-'))) {
    throw new Error('Provide --base and either component-relative --test file arguments or -- command [args]');
  }
  const component = values.component;
  if (component !== '.' && !relativePath(component)) {
    throw Object.assign(new Error('Provide --component as a repository-relative directory'), { code: 'exact-tree-invalid-component' });
  }
  const windowsTarget = values['windows-target'];
  if (windowsTarget !== undefined && (!windowsTarget || component !== 'apps/cli' || !command.length
    || tokens.some(token => !['base', 'repo', 'component', 'patch', 'windows-target'].includes(token.name)))) {
    throw Object.assign(new Error('Windows exact execution takes one apps/cli tree and a raw command after --'),
      { code: 'exact-tree-invalid-windows-request' });
  }
  const measureCliCompilerMemory = values['measure-cli-compiler-memory'];
  if (measureCliCompilerMemory && (component !== 'apps/cli' || values.class !== 'compilation-cli'
    || values.red || values['red-patch'].length)) {
    throw Object.assign(new Error('CLI compiler measurement requires apps/cli, compilation-cli and one GREEN phase'),
      { code: 'exact-tree-invalid-measurement' });
  }
  const env = exactGitEnv();
  const repo = exactGitAt(resolve(cwd, values.repo ?? '.'), env)(['rev-parse', '--show-toplevel']);
  const git = exactGitAt(repo, env);
  const runner = readExactTreeCommand(command).argv;
  const direct = command.length ? directVitestSelection(runner, component) : undefined;
  const literalTests = exactLiteralTestPaths(direct);
  const tests = literalTests ?? named;
  const unitConfig = !direct?.config || direct.config === CLI_UNIT_VITEST_CONFIG;
  const redPatches = values['red-patch'];
  const expectedRedErrors = values['expect-red-error'].length ? parseRedErrorExpectations({
    declarations: values['expect-red-error'], paired: values.red || redPatches.length,
    tests, command, cwd: resolve(repo, component),
  }) : [];
  const base = git(['rev-parse', '--verify', '--end-of-options', `${values.base}^{tree}`]);
  const scratch = values.patch.length || redPatches.length ? allocateRegisteredScratch('commit-scratch') : undefined;
  const variant = patches => {
    if (!patches.length) return base;
    const index = { env: { ...env, GIT_INDEX_FILE: join(scratch, 'index') } };
    git(['read-tree', base], index);
    for (const path of patches) {
      try {
        git(['-c', 'apply.ignoreWhitespace=false', 'apply', '--cached', '--whitespace=nowarn', '--', resolve(cwd, path)], index);
      } catch (cause) {
        throw Object.assign(new Error(`Patch ${path} failed against ${base}: ${cause.stderr?.trim() || cause.message}`, { cause }),
          { code: 'exact-tree-patch-rejected' });
      }
    }
    return git(['write-tree'], index);
  };
  let red;
  let green;
  try {
    red = values.red || redPatches.length ? variant(redPatches) : undefined;
    green = variant(values.patch);
  } finally {
    if (scratch) removeRegisteredScratch(scratch);
  }
  const cliSourceTests = component === 'apps/cli' && tests.length > 0 && unitConfig
    && (!literalTests || !tests.some(file => CLI_INTEGRATION_RE.test(file)));
  const cliTestPreparations = cliSourceTests ? {} : undefined;
  const cliPreparationInputs = cliSourceTests ? cliHostPreparationInputs(git, tests) : undefined;
  const focusedFiles = unitConfig && tests.length >= 1 && tests.length <= 2 && component !== '.' && component !== 'packages/tests'
    && !values['server-source']
    && tests.every(file => TEST_FILE_RE.test(file) && !CLI_INTEGRATION_RE.test(file)
      && !/(^|[/.])(?:browser|composed|e2e|integration)[/.]/u.test(file))
    && !selectsDefaultCompilerTest(component, tests, `/${component}`);
  const cliSourceOnly = cliSourceTests && focusedFiles && !red
    && (!values.class || values.class === 'focused-validation-cli')
    && cliSourceOnlyArguments(command, declaredTools, direct, literalTests)
    && sourceTestNativeScope(component, tests, `/${component}`) === 'host-native';
  const judgedTrees = new Set([green, red].filter(Boolean));
  const regularTestTrees = [];
  const config = direct?.config && !posix.isAbsolute(direct.config) ? direct.config : undefined;
  for (const tree of judgedTrees) {
    if (component !== '.') {
      let componentType;
      try {
        componentType = git(['cat-file', '-t', `${tree}:${component}`]);
      } catch (error) {
        if (typeof error.status !== 'number') throw error;
      }
      if (componentType !== 'tree') {
        throw Object.assign(new Error(`Component ${component} is missing from tree ${tree}`), { code: 'exact-tree-invalid-component' });
      }
    }
    if (tests.length || config) {
      if (component === 'apps/server' && tests.length && unitConfig) assertServerUnitTestSelection(git, tree, tests);
      const { regularFiles, regularPackage } = inspectExactTestFiles(git, { tree, component, tests, config, includePackage: true });
      if (regularFiles && regularPackage) regularTestTrees.push(tree);
      if (cliTestPreparations) {
        const packageRoot = `/${component}`;
        let scope;
        if (regularFiles && regularPackage && cliSourceOnly && hasCliSourceOnlyPreparation(git, tree, tests)) {
          scope = CLI_SOURCE_ONLY_PREPARATION;
        } else if (regularFiles && hasCliPreparationInputs(git, tree, cliPreparationInputs)) {
          scope = sourceTestNativeScope(component, tests.map(file => posix.join(packageRoot, file)), packageRoot);
        }
        cliTestPreparations[tree] = { regularFiles, scope };
      }
    }
  }
  if (windowsTarget) return { repo, base, green, component, windowsTarget, command };
  const preparationComponent = component.startsWith('apps/') ? component.split('/').slice(0, 2).join('/') : component;
  const readTestSources = path => {
    const file = relative(repo, path).split(sep).join('/');
    const sources = [];
    // Both phases use the same placement. A declaration in either phase needs
    // a worker with that host tool, even if the submitting checkout is sparse.
    for (const tree of judgedTrees) {
      try { sources.push(git(['cat-file', 'blob', `${tree}:${file}`], { trimOutput: false })); }
      catch (error) { if (error.status !== 128) throw error; }
    }
    return sources;
  };
  const placement = resolveExactTreeRunnerPlacement(command, { repoRoot: repo, cwd: component, env,
    resourceClass: values.class, readTestSources });
  let uiPairLayoutChanged;
  if (red && preparationComponent === 'apps/ui' && placement.validationKind !== 'typecheck') {
    const { error, status } = spawnSync('git', exactTreeLayoutDiff(red, green), {
      cwd: repo, env, stdio: ['ignore', 'ignore', 'inherit'],
    });
    if (error) throw error;
    uiPairLayoutChanged = exactTreeLayoutChanged(status);
  }
  const sourceOnly = cliTestPreparations?.[green]?.scope === CLI_SOURCE_ONLY_PREPARATION;
  const tools = new Set(preparationComponent === 'apps/cli' && !sourceOnly && placement.validationKind !== 'typecheck' ? ['go'] : []);
  for (const tool of placement.requiredTools?.split(/\s+/u) ?? []) if (tool) tools.add(tool);
  for (const tool of declaredTools) tools.add(tool);
  const requiredTools = [...tools].join(',') || undefined;
  // Only an explicit unit selection in a single package earns the small-run
  // offer order. The worker's resource reservation still covers the full prep.
  const focusedTestTrees = focusedFiles && supportsFocusedTestTools(component, requiredTools)
    && FOCUSED_TEST_ADMISSION_CLASSES.includes(placement.resourceClass)
    ? regularTestTrees.filter(tree => component !== 'apps/cli' || cliTestPreparations[tree]?.scope === 'host-native' || sourceOnly) : [];
  // Carry the matching setup in the command so older grant-time launchers also
  // run this prepared profile when native tools were omitted from admission.
  const testCommand = sourceOnly ? ['env', `${CLI_SOURCE_ONLY_TESTS_ENV}=${JSON.stringify(literalTests)}`,
    ...command, '--config', CLI_IN_MEMORY_VITEST_CONFIG]
    : command.length ? command : ['pnpm', 'exec', 'vitest', 'run', '--maxWorkers=1', ...tests];
  let baseline;
  if (!expectedRedErrors.length && red && red !== base && green !== base && (tests.length
    || isDirectVitestCommand(readExactTreeCommand(command).argv, resolve(repo, component)))) {
    let baseTests = tests;
    if (tests.length) {
      const files = exactTestFilePaths(exactTestFileRows(git, base, tests.map(file => posix.join(component, file))));
      baseTests = tests.filter(file => files.has(posix.join(component, file)));
    }
    if (!tests.length || baseTests.length) {
      if (literalTests) {
        const omitted = new Set(direct.indices.filter((_, index) => !baseTests.includes(tests[index])));
        baseline = { tree: base, tests: [], literalTests: baseTests,
          command: command.filter((_, index) => !omitted.has(index - (command.length - runner.length))) };
      } else {
        baseline = { tree: base, tests: baseTests,
          command: tests.length ? [...testCommand.slice(0, -tests.length), ...baseTests] : testCommand };
      }
    }
  }
  return { repo, base, red, green, component, preparationComponent, resourceClass: placement.resourceClass, requiredTools, tests: named,
    ...(literalTests ? { literalTests } : {}),
    ...(focusedTestTrees.length ? { focusedTestTrees } : {}),
    ...(uiPairLayoutChanged !== undefined ? { uiPairLayoutChanged } : {}),
    ...(cliTestPreparations ? { cliTestPreparations } : {}),
    ...(placement.validationKind ? { validationKind: placement.validationKind } : {}),
    ...(placement.prepareUiCompilerBundles ? { prepareUiCompilerBundles: true } : {}),
    ...(placement.compilerTestSuite ? { compilerTestSuite: true } : {}),
    ...(placement.preparationScope ? { preparationScope: placement.preparationScope } : {}),
    ...(values['server-source'] ? { serverSource: true } : {}),
    ...(values['queue-first'] ? { queueFirst: true } : {}),
    ...(seedFocusedCheckoutCount !== undefined ? { seedFocusedCheckoutCount } : {}),
    ...(values['seed-focused-checkout'] || seedFocusedCheckoutCount !== undefined ? { focusedWorktree: true, seedFocusedCheckout: true } : {}),
    ...(measureCliCompilerMemory ? { measureCliCompilerMemory: true } : {}),
    ...(expectedRedErrors.length ? { expectedRedErrors } : {}),
    ...(baseline ? { baseline } : {}),
    command: testCommand };
}

export function exactTreePhases({ red, green }) {
  return [...(red ? [{ name: 'RED', tree: red, expected: 1 }] : []), { name: 'GREEN', tree: green, expected: 0 }];
}

export function exactBaselineRequest(request) {
  const { tree, tests, command, literalTests } = request.baseline;
  return { ...request, red: undefined, green: tree, baseline: undefined, baselineProbe: true, tests, command, literalTests };
}

// Admission precedes the Git transfer. Send only the revision owner's install
// keys, not the package set or a claim that the worker has an installation.
export async function exactRevisionInstalls({ repo, red, green, baseline }, readBlobs) {
  const { DEPENDENCY_INPUT } = await import('../../workspaces/commitLockfile.mjs');
  const { inspectDependencyTreeInputs, dependencyInputsIdentity } =
    await import('../../../apps/stack/scripts/utils/proc/dependency_refresh.mjs');
  const installs = {};
  const git = exactGitAt(repo);
  const pathsAt = args => git(args, { maxBuffer: 2 ** 31 - 1 }).split('\0').filter(Boolean);
  const greenInputs = new Set();
  for (const tree of new Set([green, red, baseline?.tree].filter(Boolean))) {
    if (tree !== green && !pathsAt(['diff', '--name-only', '--no-renames', '-z', green, tree])
      .some(path => DEPENDENCY_INPUT.test(path) || greenInputs.has(path))) {
      installs[tree] = installs[green];
      continue;
    }
    const [yaml] = readBlobs(repo, [`${tree}:pnpm-workspace.yaml`]);
    if (!yaml) continue;
    const { paths, inputSnapshot, dependencyIdentity } = await inspectDependencyTreeInputs({
      installDir: repo, workspace: yaml,
      directories: dir => pathsAt(['--literal-pathspecs', 'ls-tree', '-d', '--name-only', '-z', tree, '--',
        ...(dir ? [dir.replaceAll('\\', '/') + '/'] : [])]).map(path => posix.basename(path)),
      readFiles: paths => {
        if (paths.some(path => !relativePath(path) || /[\r\n]/u.test(path))) throw new Error('Invalid exact dependency path');
        return readBlobs(repo, paths.map(path => `${tree}:${path}`), { binary: true });
      },
    });
    if (tree === green) for (const path of paths) greenInputs.add(path);
    const keysFor = nodeAbi => {
      const identity = architecture => dependencyInputsIdentity({ ...dependencyIdentity, nodeAbi, platform: 'linux', architecture }, inputSnapshot);
      return { x64: identity('x64'), arm64: identity('arm64') };
    };
    // Keep the controller's keys at the top level for existing clients. The
    // Linux pool also runs ABI 137 (nl1/nl3) and 147 (nl2) as of 2026-12-21.
    const { nodeAbi } = dependencyIdentity;
    const byNodeAbi = {};
    for (const abi of ['137', '147']) if (abi !== nodeAbi) byNodeAbi[abi] = keysFor(abi);
    installs[tree] = { nodeAbi, ...keysFor(nodeAbi), byNodeAbi };
  }
  return installs;
}

export async function prepareExactTreeRequest(cwd, argv) {
  const input = prepareExactTreeInput(cwd, argv);
  if (!input.windowsTarget) {
    const { readBlobs } = await import('../../workspaces/commitPackageTypecheck.mjs');
    input.revisionInstalls = await exactRevisionInstalls(input, readBlobs);
  }
  if (!input.requiredTools?.split(',').includes('docker')) return input;
  const policy = await resolvePackageCommandPolicy(input.command, {
    repoRoot: input.repo, cwd: resolve(input.repo, input.component),
    // The literal command already got its prerequisites from the judged trees.
    // Nested commands still use the ordinary package policy when they resolve.
    ...(input.literalTests ? { capturedVitestPreparation: {
      command: input.command, requiredTools: input.requiredTools.replaceAll(',', ' '), preparationScope: input.preparationScope,
    } } : {}),
  });
  if (policy.serverSource) input.serverSource = true;
  const preparationScope = policy.component === input.preparationComponent ? policy.preparationScope : undefined;
  if (!preparationScope && !policy.nestedWorkspaceCustody) return input;
  input.requiredTools = [...new Set([...input.requiredTools.split(','), ...policy.requiredTools.split(/\s+/u).filter(Boolean)])].join(',');
  if (preparationScope) input.preparationScope = preparationScope;
  if (policy.nestedWorkspaceCustody) {
    input.resourceClass = largestHeavyweightClass(policy.heavyClass, input.resourceClass);
    const { workspaceLock, bootstrap, validation, selfPublisher, commandClass } = policy;
    input.workspaceCustody = { workspaceLock, bootstrap, validation, selfPublisher, commandClass };
  }
  return input;
}
