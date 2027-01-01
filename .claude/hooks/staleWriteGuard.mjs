import { readFileSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { commandWords, gitCommand, shellCommands, shellScopeState } from './shellCommands.mjs';

export function evaluateAddFileOverwrite(event) {
  const input = event.tool_input ?? event.args ?? {};
  const patch = typeof input === 'string' ? input : input.patch ?? input.command ?? input.input;
  if (typeof patch !== 'string') return '';
  const cwd = input.cwd ?? event.cwd ?? process.cwd();
  let inUpdate = false;
  for (const line of patch.split(/\r?\n/)) {
    // apply_patch trims hunk headers, but leading spaces in an Update are context.
    const header = /^\*\*\* (Add|Delete|Update) File: (.+)$/.exec(inUpdate ? line.trimEnd() : line.trim());
    if (!header) continue;
    const [, operation, file] = header;
    inUpdate = operation === 'Update';
    if (operation !== 'Add') continue;

    // apply_patch treats Add File as a write even when the file already exists.
    let target;
    try { target = realpathSync.native(path.resolve(cwd, file)); }
    catch { continue; }
    const tracked = spawnSync('git', [
      '--literal-pathspecs', '-C', path.dirname(target), 'ls-files', '--error-unmatch', '--', path.basename(target),
    ], { stdio: 'ignore' });
    if (tracked.status === 0) {
      return `BLOCKED: Add File would overwrite the tracked file ${JSON.stringify(file)}. Read the current file and use Update File with matching context.\n`;
    }
  }
  return '';
}

// Each whole copy takes about 2 GB of a disk that everybody shares, and on 31 December 2026 eleven came in one night.
const copyRefusal = `a whole copy of this repository. Without one:
  run a test: apps/stack/bin/hstack-exec --base=<commit> --patch=<file> -- <test>
  read: git show <commit>:<path>, git grep <word> <commit>
  see whether a patch fits: GIT_INDEX_FILE=<temporary file> git read-tree <commit>, then the same with git apply --cached <patch>
  take single files: git archive <commit> <path>...`;

function copiesWholeTree(action, operands, isRepository) {
  if (action === 'worktree') return operands[0] === 'add';
  if (action === 'clone') return operands.some(isRepository);
  if (action === 'checkout-index') return operands.some((arg) => arg === '--all' || /^-[a-z]*a[a-z]*$/.test(arg)) && operands.some((arg) => arg.startsWith('--prefix'));
  if (action !== 'archive') return false;
  const names = operands.filter((arg, index) => !arg.startsWith('-') && !['-o', '--output', '--format', '--prefix', '--add-file', '--mtime'].includes(operands[index - 1]));
  return names.length > 0 && !names[0].includes(':') && names.slice(1).every((name) => name === '.');
}

export function evaluateStaleWriteGuard(commands) {
  const writesGitTree = (script) => /\[\s*['"]git['"]\s*,\s*['"]read-tree['"]\s*,\s*(?:['"]--reset['"]\s*,\s*)?['"][0-9a-f]{7,40}['"]\s*\]/.test(script)
    && /['"]commit-tree['"]/.test(script)
    && /['"]rev-parse['"]\s*,\s*['"]HEAD['"]/.test(script);
  const refusal = 'stale Git bytes into shared source: run the test on the older commit with apps/stack/bin/hstack-exec --base=<commit>; never restore older bytes over shared source';
  for (const { args, redirects } of commands) {
    const [executable = '', ...operands] = commandWords(args);
    if (!/^python(?:[23](?:\.\d+)?)?$/.test(path.basename(executable))) continue;
    const code = operands.indexOf('-c');
    const script = code >= 0 ? operands[code + 1] : redirects.find(({ body }) => body !== undefined)?.body;
    if (script && writesGitTree(script)) return refusal;
  }
  if (!commands.some(({ args }) => ['show', 'cat-file', 'archive', 'checkout-index', 'worktree', 'clone'].includes(gitCommand(args)?.action))) return '';
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  const root = path.resolve(result.status === 0 ? result.stdout.trim() : process.cwd());
  const within = (base, target) => target === base || target.startsWith(`${base}${path.sep}`);
  const stateFor = shellScopeState((parent) => ({
    cwd: parent?.cwd ?? process.cwd(),
    variables: new Map(parent?.variables),
    staleOutput: false,
  }));
  const staleFiles = new Set();
  let blocked = false;
  let archived = false;
  let copied = false;
  for (const { args: words, redirects, scope, precedingOperator } of commands) {
    const state = stateFor(scope);
    const { cwd, variables } = state;
    if (!['|', '|&'].includes(precedingOperator)) state.staleOutput = false;
    const expand = (word) => word.replace(/\$\{(\w+)\}|\$(\w+)/g, (match, braced, plain) => variables.get(braced ?? plain) ?? ((braced ?? plain) === 'TMPDIR' ? (process.env.TMPDIR || '/tmp') : match));
    const resolve = (word, base) => path.resolve(base, expand(word));
    const shared = (word, base) => {
      const target = resolve(word, base);
      return within(root, target) && !within(path.join(root, '.project/tmp'), target);
    };
    const args = commandWords(words);
    if (!args.length) {
      for (const assignment of words) {
        const equal = assignment.indexOf('=');
        if (equal >= 0) variables.set(assignment.slice(0, equal), expand(assignment.slice(equal + 1)));
      }
    }
    if (args[0] === 'cd' && args[1]) { state.cwd = resolve(args[1], cwd); continue; }
    const { action, operands = [], directories = [] } = gitCommand(words) ?? {};
    const gitCwd = directories.reduce((base, directory) => resolve(directory, base), cwd);
    if (action && (action === 'clone' || within(root, gitCwd)) && copiesWholeTree(action, operands, (arg) => {
      const source = resolve(arg.replace(/^file:\/\//, ''), gitCwd);
      return source === root || source === path.join(root, '.git');
    })) {
      if (action === 'archive') archived = true;
      else copied = true;
    }
    // Unpacked at once, or from the file it was written to.
    if (archived && args[0] === 'tar' && args.some((arg) => arg === '--extract' || /^-?[A-Za-z]*x[A-Za-z]*$/.test(arg))) copied = true;
    const blob = operands.some((arg) => !arg.startsWith('-') && arg.includes(':'));
    if ((action === 'show' || (action === 'cat-file' && operands.includes('-p'))) && blob) state.staleOutput = true;
    if (action === 'archive') state.staleOutput = true;
    if (action === 'checkout-index') {
      const prefix = operands.find((arg) => arg.startsWith('--prefix='))?.slice(9)
        ?? (operands.includes('--prefix') ? operands[operands.indexOf('--prefix') + 1] : undefined);
      // --temp only writes temporary names; --prefix scopes actual checkout writes.
      if (!operands.includes('--temp') && shared(prefix ?? '.', gitCwd)) blocked = true;
    }
    if (state.staleOutput) {
      for (const { target, writesFile } of redirects) {
        if (!writesFile || !target) continue;
        if (shared(target, cwd)) blocked = true;
        staleFiles.add(resolve(target, cwd));
      }
      if (args[0] === 'tee') {
        for (const target of args.slice(1).filter((arg) => !arg.startsWith('-'))) {
          if (shared(target, cwd)) blocked = true;
          staleFiles.add(resolve(target, cwd));
        }
      }
      if (args[0] === 'tar' && args.some((arg) => arg === '--extract' || /^-?[A-Za-z]*x[A-Za-z]*$/.test(arg))) {
        const directoryIndex = args.findIndex((arg) => arg === '-C' || arg === '--directory');
        const target = args.find((arg) => arg.startsWith('--directory='))?.slice(12)
          ?? (directoryIndex >= 0 ? args[directoryIndex + 1] : '.');
        if (shared(target, cwd)) blocked = true;
      }
    }
    if (args[0] === 'mv' || args[0] === 'cp') {
      const files = args.slice(1).filter((arg) => !arg.startsWith('-'));
      if (files.length >= 2 && files.slice(0, -1).some((arg) => staleFiles.has(resolve(arg, cwd)))) {
        if (shared(files.at(-1), cwd)) blocked = true;
        staleFiles.add(resolve(files.at(-1), cwd));
      }
    }
  }
  return copied ? copyRefusal : blocked ? refusal : '';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(evaluateStaleWriteGuard(shellCommands(readFileSync(0, 'utf8'))));
}
