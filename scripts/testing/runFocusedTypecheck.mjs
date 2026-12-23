import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureFocusedWorktree } from './lib/focusedWorktreeInput.mjs';

const RESULT = 'HAPPIER_FOCUSED_TYPECHECK ';
const COMMAND = /^(?:--script=typecheck:local|(?:pnpm|yarn|npm)(?: run)?(?: --silent)? typecheck(?::local)?)$/u;

/** Packages whose compiler needs only their own source and the prepared installation. */
export function isFocusedTypecheck(component, command) {
  return component === 'packages/protocol' && COMMAND.test(command.join(' '));
}

// The lane's tree can predate this file, so the worker receives the program itself. It exits 0 when the compiler
// finished, with or without errors. Any other ending is a check that did not run.
const compile = `
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const native = createRequire(process.cwd() + '/package.json').resolve('@typescript/native/package.json');
const tsc = createRequire(native)('./lib/getExePath.js').default();
const run = spawnSync(tsc, ['-p', 'tsconfig.json', '--noEmit', '--incremental', 'false', '--customConditions', 'happier-source', '--pretty', 'false'],
  { encoding: 'utf8', maxBuffer: 2 ** 30 });
const errors = [];
for (const line of (run.stdout ?? '').split('\\n')) {
  const match = /^(\\S.*?)\\((\\d+),(\\d+)\\): error TS(\\d+): (.*)$/u.exec(line);
  if (match) errors.push({ file: match[1], line: Number(match[2]), column: Number(match[3]), code: Number(match[4]), text: match[5] });
}
if (run.status !== 0 && !errors.length) {
  console.error(run.error?.message ?? run.stdout + run.stderr);
  process.exit(1);
}
console.log(${JSON.stringify(RESULT)} + JSON.stringify(errors));
`;

/** The errors the change adds. A moved or repeated error of the base is not one of them. */
export function addedErrors(base, changed) {
  const remaining = Map.groupBy(base, ({ file, code, text }) => JSON.stringify([file, code, text]));
  return changed.filter(({ file, code, text }) => !remaining.get(JSON.stringify([file, code, text]))?.pop());
}

async function compileTree(repo, component, tree, signal) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./runExactTree.mjs', import.meta.url)), '--foreground', '--focused-tree',
    repo, component, tree, '--class=focused-validation-cli', '--', 'node', '--input-type=module', '-e', compile],
  { cwd: repo, stdio: ['ignore', 'pipe', 'inherit'], signal, killSignal: 'SIGTERM' });
  let errors;
  let pending = '';
  child.stdout.setEncoding('utf8').on('data', chunk => {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop();
    for (const line of lines) {
      if (line.startsWith(RESULT)) errors = JSON.parse(line.slice(RESULT.length));
      else console.error(line);
    }
  });
  const [status] = await once(child, 'close');
  return status === 0 ? errors : undefined;
}

/** Check a lane's package in a quick slot. The base is compiled only when the change has errors. */
export async function runFocusedTypecheck(repo, component, { signal, capture = captureFocusedWorktree, compileOne = compileTree, log = console.log } = {}) {
  const { base, tree } = await capture(repo, { signal });
  const changed = await compileOne(repo, component, tree, signal);
  if (!changed) { log(`[typecheck] ${component} NOT RUN: the compiler did not finish`); return 75; }
  if (!changed.length) { log(`[typecheck] ${component} OK: no type errors in ${tree}, base ${base}`); return 0; }
  const show = rows => { for (const { file, line, column, code, text } of rows) log(`${component}/${file}(${line},${column}): error TS${code}: ${text}`); };
  show(changed);
  log(`[typecheck] ${component} ${changed.length} error(s) in your tree. Now checking which of them base ${base} already has.`);
  const before = await compileOne(repo, component, `${base}^{tree}`, signal);
  if (!before) { log(`[typecheck] ${component} NOT RUN: ${changed.length} error(s), and base ${base} could not be compared`); return 75; }
  const added = addedErrors(before, changed);
  if (added.length < changed.length) show(added);
  log(`[typecheck] ${component} ${added.length ? 'FAILED' : 'OK'}: your change adds ${added.length} error(s); ${changed.length - added.length} were already on base ${base}`);
  return added.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, repo, component, ...command] = process.argv.slice(2);
  if (mode === '--probe') process.exitCode = isFocusedTypecheck(component, command) ? 0 : 1;
  else {
    const stop = new AbortController();
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop.abort());
    try { process.exitCode = await runFocusedTypecheck(repo, component, { signal: stop.signal }); }
    catch (error) {
      console.error(`[typecheck] ${component} NOT RUN: ${error.message}`);
      process.exitCode = stop.signal.aborted ? 130 : 75;
    }
  }
}
