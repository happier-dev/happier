import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { isDirectVitestCommand } from '../../../apps/stack/scripts/utils/dev_targets/remote_commands.mjs';
import { CLI_SOURCE_INTEGRATION_VITEST_CONFIG, readExactTreeCommand } from './exactTreeInput.mjs';
import { CLI_INTEGRATION_RE, TEST_FILE_RE } from './testFileNames.mjs';

const toolingRoot = fileURLToPath(new URL('../../../', import.meta.url)).replace(/[\\/]$/u, '');
const quote = text => (/^[\w@%+=:,./-]+$/u.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`);
const checkoutOf = cwd => (spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel'],
  { cwd, encoding: 'utf8' }).stdout ?? '').split('\n');

/**
 * The lines that run the same named Vitest files with hstack-exec, first the ones expected to fail; undefined for
 * every other run. It leaves alone what hstack-exec cannot do, runs that were accepted earlier, and UPGRADE-1223.
 */
export function namedTestCommand(argv, cwd) {
  if (/upgrade-1223/iu.test([cwd, ...argv].join(' '))) return;
  const separator = argv.indexOf('--');
  let head = separator < 0 ? argv : argv.slice(0, separator);
  const command = separator < 0 ? [] : argv.slice(separator + 1);
  if (head[0] === '--foreground') head = head.slice(1);
  const lane = head[0] === '--focused-worktree';
  if (lane) head = ['--repo', head[1] ?? '', '--component', head[2] ?? '', ...head.slice(3)];
  let values;
  try {
    ({ values } = parseArgs({ args: head, options: {
      base: { type: 'string' }, repo: { type: 'string', default: '.' }, component: { type: 'string' },
      patch: { type: 'string', multiple: true, default: [] }, 'red-patch': { type: 'string', multiple: true, default: [] },
      red: { type: 'boolean' }, test: { type: 'string', multiple: true, default: [] }, 'expect-red-error': { type: 'string', multiple: true },
      class: { type: 'string' }, 'queue-first': { type: 'boolean' }, 'required-tools': { type: 'string', multiple: true },
    } }));
  } catch {
    // Another option: not a run that the new line can replace.
    return;
  }
  if (!values.component || (!lane && !values.base)) return;
  let commands;
  if (values.test.length) {
    const groups = values.component === 'apps/cli' ? Map.groupBy(values.test, file => CLI_INTEGRATION_RE.test(file)) : new Map([[false, values.test]]);
    commands = Array.from(groups, ([integration, files]) => ['pnpm', 'exec', 'vitest', 'run',
      ...(integration ? ['--config', CLI_SOURCE_INTEGRATION_VITEST_CONFIG] : []), ...files]);
  } else {
    // This configuration builds every package first; hstack-exec has not been proven with it.
    if (!command.length || command.some(arg => /(?:^|[=/])vitest\.integration\.config/u.test(arg))) return;
    if (!command.some(arg => TEST_FILE_RE.test(arg)) || !isDirectVitestCommand(readExactTreeCommand(command).argv, values.component)) return;
    commands = [command];
  }
  const [repository, repo] = checkoutOf(resolve(cwd, values.repo));
  const own = checkoutOf(toolingRoot);
  if (!repository || repository !== own[0]) return;
  const phases = [...(values.red || values['red-patch'].length ? [values['red-patch']] : []), values.patch];
  return phases.flatMap(patches => commands.map(one => [join(toolingRoot, 'apps/stack/bin/hstack-exec'),
    ...(repo === own[1] ? [] : [`--repo=${repo}`]),
    ...(lane ? ['--worker'] : [`--base=${values.base}`]), ...patches.map(path => `--patch=${resolve(cwd, path)}`),
    `--cwd=${values.component}`, '--', ...one].map(quote).join(' ')));
}
