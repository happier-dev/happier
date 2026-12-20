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

export function evaluateStaleWriteGuard(commands) {
  const writesGitTree = (script) => /\[\s*['"]git['"]\s*,\s*['"]read-tree['"]\s*,\s*(?:['"]--reset['"]\s*,\s*)?['"][0-9a-f]{7,40}['"]\s*\]/.test(script)
    && /['"]commit-tree['"]/.test(script)
    && /['"]rev-parse['"]\s*,\s*['"]HEAD['"]/.test(script);
  const refusal = 'stale Git bytes into shared source: observe RED in an OS-temp copy or a separate git worktree add; never restore older bytes over shared source';
  for (const { args, redirects } of commands) {
    const [executable = '', ...operands] = commandWords(args);
    if (!/^python(?:[23](?:\.\d+)?)?$/.test(path.basename(executable))) continue;
    const code = operands.indexOf('-c');
    const script = code >= 0 ? operands[code + 1] : redirects.find(({ body }) => body !== undefined)?.body;
    if (script && writesGitTree(script)) return refusal;
  }
  if (!commands.some(({ args }) => ['show', 'cat-file', 'archive', 'checkout-index'].includes(gitCommand(args)?.action))) return '';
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
  return blocked ? refusal : '';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(evaluateStaleWriteGuard(shellCommands(readFileSync(0, 'utf8'))));
}
