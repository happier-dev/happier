import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { commandWords, shellCommands, shellScopeState } from './shellCommands.mjs';

export function evaluateSearchCommandGuard(commands) {
  const basename = (value) => path.posix.basename(value.replaceAll('\\', '/'));
  const searchCommands = new Set(['rg', 'grep', 'find', 'bfs', 'du', 'ugrep', 'fd', 'fdfind', 'ag']);
  if (!commands.some(({ args }) => {
    const executable = basename(commandWords(args)[0] ?? '');
    return searchCommands.has(executable) || executable === 'hstack-exec';
  })) return '';
  const repoRootResult = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  const repoRoot = repoRootResult.status === 0 ? repoRootResult.stdout.trim() : process.cwd();
  const root = path.resolve(repoRoot);

  const isRootPath = (value, cwd) => {
    if (value === root || value === `${root}/`) return true;
    if (value === '$(git rev-parse --show-toplevel)' || value === '`git rev-parse --show-toplevel`') return true;
    return path.resolve(cwd, value) === root;
  };

  const searchesWholeTree = (paths, cwd) => {
    if (paths.length === 0) return cwd === root;
    if (paths.some((value) => isRootPath(value, cwd))) return true;
    if (paths.some((value) => /^(?:\.\/)?\*(?:\/)?$/.test(value) && cwd === root)) return true;
    if (paths.length < 2) return false;
    // An explicit list of all visible top-level directories is another spelling of a root search.
    const selected = new Set(paths.map((value) => path.resolve(cwd, value)));
    const directories = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'));
    return directories.length > 0 && directories.every((entry) => selected.has(path.join(root, entry.name)));
  };

  const patternOptions = new Set(['-e', '--regexp', '-f', '--file']);
  const valueOptions = new Set([
    ...patternOptions, '-g', '--glob', '--iglob', '-t', '--type', '-T', '--type-not',
    '-m', '--max-count', '-A', '--after-context', '-B', '--before-context', '-C', '--context',
    '-j', '--threads', '--encoding', '--color', '--colors', '--sort', '--sortr',
    '--max-depth', '--max-filesize', '--exclude', '--include', '--exclude-dir',
    '-E', '-d', '--extension', '--base-directory', '--changed-within', '--changed-before',
    '--size', '--owner',
  ]);
  const searchPaths = (args) => {
    const operands = [];
    const explicitPaths = [];
    let hasPattern = false;
    let options = true;
    for (let index = 0; index < args.length; index++) {
      const arg = args[index];
      if (options && arg === '--') { options = false; continue; }
      if (options && arg.startsWith('-')) {
        const option = arg.split('=')[0];
        if (option === '--search-path') {
          const explicit = arg.includes('=') ? arg.slice(option.length + 1) : args[++index];
          if (explicit) explicitPaths.push(explicit);
          continue;
        }
        if (patternOptions.has(option) || /^-[ef].+/.test(arg)) hasPattern = true;
        if (valueOptions.has(option) && !arg.includes('=')) index++;
        continue;
      }
      operands.push(arg);
    }
    return [...explicitPaths, ...(hasPattern ? operands : operands.slice(1))];
  };
  const findLeadingFlags = new Set(['-H', '-L', '-P', '-E', '-X', '-d', '-s', '-x']);
  const findLeadingValueFlags = new Set(['-S', '-D', '-f', '-j']);
  const findStartPaths = (args) => {
    const paths = [];
    let index = 0;
    while (index < args.length) {
      const arg = args[index];
      if (findLeadingFlags.has(arg) || /^-O\d*$/.test(arg)) { index++; continue; }
      if (findLeadingValueFlags.has(arg)) { index += 2; continue; }
      break;
    }
    while (index < args.length) {
      const arg = args[index];
      if (arg.startsWith('-') || arg === '(' || arg === '!') break;
      paths.push(arg);
      index++;
    }
    return paths;
  };

  const isSearchOverRoot = (rawWords, cwd) => {
    const words = commandWords(rawWords);
    const executable = basename(words[0] ?? '');
    if (executable === 'hstack-exec') {
      if (words.includes('--local')) {
        const separatorIndex = words.indexOf('--');
        if (separatorIndex === -1) return false;
        return isSearchOverRoot(words.slice(separatorIndex + 1), cwd);
      }
      return false;
    }
    if (!searchCommands.has(executable)) return false;

    const rawArgs = words.slice(1);
    if (executable === 'grep' && !rawArgs.some((arg) => arg === '--recursive' || /^-[^-]*[rR]/.test(arg))) return false;
    if (executable === 'find' || executable === 'bfs') {
      return searchesWholeTree(findStartPaths(rawArgs), cwd);
    }
    if (executable === 'du') return searchesWholeTree(rawArgs.filter((arg) => !arg.startsWith('-')), cwd);
    return searchesWholeTree(searchPaths(rawArgs), cwd);
  };

  const stateFor = shellScopeState((parent) => ({ cwd: parent?.cwd ?? process.cwd() }));
  for (const { args, scope } of commands) {
    const state = stateFor(scope);
    if (isSearchOverRoot(args, state.cwd)) return 'repo-wide search on controller';
    const [executable, target] = commandWords(args);
    if (executable === 'cd' && target) {
      state.cwd = isRootPath(target, state.cwd) ? root : path.resolve(state.cwd, target);
    }
  }
  return '';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(evaluateSearchCommandGuard(shellCommands(readFileSync(0, 'utf8'))));
}
