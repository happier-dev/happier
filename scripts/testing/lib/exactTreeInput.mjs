import { execFileSync } from 'node:child_process';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { allocateRegisteredScratch, removeRegisteredScratch } from '../../../apps/stack/scripts/utils/dev_targets/registered_scratch.mjs';
import { resolveExactTreeRunnerPlacement } from '../../../apps/stack/scripts/utils/dev_targets/remote_commands.mjs';

const options = {
  base: { type: 'string' },
  component: { type: 'string' },
  class: { type: 'string' },
  'queue-first': { type: 'boolean' },
  'measure-cli-compiler-memory': { type: 'boolean' },
  patch: { type: 'string', multiple: true, default: [] },
  'red-patch': { type: 'string', multiple: true, default: [] },
  red: { type: 'boolean' },
  test: { type: 'string', multiple: true, default: [] },
};

function relativePath(path) {
  return path && !isAbsolute(path) && !path.includes('\\') &&
    path.split('/').every(part => part && part !== '.' && part !== '..');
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

function runsCoreSlow(command, cwd) {
  const { argv } = readExactTreeCommand(command);
  const [executable = '', first = '', second = ''] = argv;
  const tool = basename(executable);
  const heartbeat = ['node', 'nodejs'].includes(tool)
    && resolve(cwd, first) === join(cwd, 'scripts/run-vitest-with-heartbeat.mjs');
  const vitest = tool === 'vitest' || (tool === 'pnpm' && first === 'exec' && second === 'vitest');
  if (!heartbeat && !vitest) return false;
  const args = argv.slice(heartbeat ? 2 : tool === 'vitest' ? 1 : 3);
  let config;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--config' || (!heartbeat && arg === '-c')) config = args[++index];
    else if (arg.startsWith('--config=')) config = arg.slice('--config='.length);
  }
  return Boolean(config && resolve(cwd, config) === join(cwd, 'vitest.core.slow.config.ts'));
}

export function prepareExactTreeInput(cwd, argv) {
  const separator = argv.indexOf('--');
  const { values } = parseArgs({ options, args: separator < 0 ? argv : argv.slice(0, separator) });
  const command = separator < 0 ? [] : argv.slice(separator + 1);
  const tests = values.test;
  if (!values.base || Boolean(command.length) === Boolean(tests.length) || !tests.every(path => relativePath(path) && !path.startsWith('-'))) {
    throw new Error('Provide --base and either component-relative --test file arguments or -- command [args]');
  }
  const component = values.component;
  if (component !== '.' && !relativePath(component)) {
    throw Object.assign(new Error('Provide --component as a repository-relative directory'), { code: 'exact-tree-invalid-component' });
  }
  const measureCliCompilerMemory = values['measure-cli-compiler-memory'];
  if (measureCliCompilerMemory && (component !== 'apps/cli' || values.class !== 'compilation-cli'
    || values.red || values['red-patch'].length)) {
    throw Object.assign(new Error('CLI compiler measurement requires apps/cli, compilation-cli and one GREEN phase'),
      { code: 'exact-tree-invalid-measurement' });
  }
  const env = { ...process.env };
  for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete env[name];
  const gitAt = folder => (args, settings = {}) => execFileSync('git', args, {
    cwd: folder, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...settings,
  }).trim();
  const repo = gitAt(cwd)(['rev-parse', '--show-toplevel']);
  const git = gitAt(repo);
  const base = git(['rev-parse', '--verify', '--end-of-options', `${values.base}^{tree}`]);
  const redPatches = values['red-patch'];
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
  for (const tree of new Set([red, green].filter(Boolean))) {
    if (component !== '.') {
      try {
        if (git(['cat-file', '-t', `${tree}:${component}`]) === 'tree') continue;
      } catch (error) {
        if (typeof error.status !== 'number') throw error;
      }
      throw Object.assign(new Error(`Component ${component} is missing from tree ${tree}`), { code: 'exact-tree-invalid-component' });
    }
  }
  const preparationComponent = component.startsWith('apps/') ? component.split('/').slice(0, 2).join('/') : component;
  const placement = command.length
    ? resolveExactTreeRunnerPlacement(readExactTreeCommand(command).argv, { repoRoot: repo, cwd: component })
    : {};
  const resourceClass = values.class ?? placement.resourceClass ?? ({ 'apps/ui': 'focused-validation-ui', 'apps/cli': 'focused-validation-cli' }[preparationComponent] ?? 'focused-validation');
  const coreSlow = component === 'packages/tests' && runsCoreSlow(command, join(repo, component));
  const tools = new Set(preparationComponent === 'apps/cli' || coreSlow ? ['go'] : []);
  for (const tool of placement.requiredTools?.split(/\s+/u) ?? []) if (tool) tools.add(tool);
  const requiredTools = [...tools].join(',') || undefined;
  return { repo, base, red, green, component, preparationComponent, resourceClass, requiredTools, tests,
    ...(coreSlow ? { preparationScope: 'host-native' } : {}),
    ...(values['queue-first'] ? { queueFirst: true } : {}),
    ...(measureCliCompilerMemory ? { measureCliCompilerMemory: true } : {}),
    command: command.length ? command : ['pnpm', 'exec', 'vitest', 'run', '--maxWorkers=1', ...tests] };
}
