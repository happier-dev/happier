import { execFile, spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, parse, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { compilerDiagnosticFromLine } from '../testing/lib/compilerBaseline.mjs';
import { writeJsonAtomic } from '../../apps/stack/scripts/utils/fs/json.mjs';
import { typecheckCompilerOptions } from './resolveTypeScriptCliInvocation.mjs';
import { readTypecheckProject } from './deriveTypecheckProjects.mjs';
import { redactFailureDiagnostic } from '../../apps/stack/scripts/utils/proc/proc.mjs';

// EX_TEMPFAIL distinguishes an unavailable check from compiler diagnostics.
export const typecheckUnavailableStatus = 75;

const execute = promisify(execFile);
const portable = value => value.replaceAll('\\', '/');
const location = row => `${row.line}:${row.code}`;
const inside = value => value !== '..' && !value.startsWith('../') && !isAbsolute(value);
const introspection = new Set(['--explainfiles', '--listfiles', '--listfilesonly', '--traceresolution', '--diagnostics', '--extendeddiagnostics']);

function diagnosticLocations(diagnosticsByPath) {
  return Object.entries(diagnosticsByPath).flatMap(([file, rows]) =>
    rows.map(row => `${file}:${row.line}:TS${row.code}`)).sort();
}

export function compareTouchedTypecheckLocations({ baseline, current, paths }) {
  const selected = new Set(paths.map(path => portable(path).replace(/\/+$/u, '')));
  const touched = value => {
    let file = /^(.+):\d+:TS\d+$/u.exec(value)[1];
    while (file) {
      if (selected.has(file)) return true;
      const separator = file.lastIndexOf('/');
      if (separator < 0) break;
      file = file.slice(0, separator);
    }
    return false;
  };
  const before = new Set(baseline);
  const after = new Set(current);
  const added = [...after].filter(row => !before.has(row));
  return {
    added: added.filter(touched).sort(),
    removed: [...before].filter(row => !after.has(row) && touched(row)).sort(),
    unattributed: added.filter(row => !touched(row)).sort(),
  };
}

/** Observe the selected compiler roots, without freezing a shared checkout or
 * invalidating a completed compiler verdict when another lane edits them.
 * Finite project membership already includes its imported source closure.
 */
export async function createTypecheckInputObservation(projects, cwd = process.cwd()) {
  const capturedAt = new Date().toISOString();
  const inputs = new Map();
  const signature = async path => {
    const info = await stat(path, { bigint: true }).catch(error => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return;
      throw error;
    });
    return info && [info.dev, info.ino, info.mode, info.size, info.mtimeNs, info.ctimeNs].join(':');
  };
  const uniquePaths = new Set();
  for (const project of projects) {
    const options = typecheckCompilerOptions(project.args, cwd);
    if (!options?.configFilePath) continue;
    const { parsed } = readTypecheckProject(options.configFilePath);
    for (const path of [...parsed.fileNames, options.configFilePath,
      ...(project.authoredProject ? [resolve(cwd, project.authoredProject)] : [])]) {
      uniquePaths.add(path);
    }
  }
  const initialSignatures = await Promise.all([...uniquePaths].map(async (path) => [path, await signature(path)]));
  for (const [path, sig] of initialSignatures) inputs.set(path, sig);
  return {
    async publish() {
      const checked = await Promise.all([...inputs.entries()].map(async ([path, before]) => (
        await signature(path) !== before ? portable(relative(cwd, path)) : null
      )));
      return { capturedAt, basis: 'selected-project-inputs', changed: checked.filter(Boolean).sort() };
    },
  };
}

class DiagnosticSnapshotError extends Error {
  constructor(step, cause) {
    super('Typecheck diagnostic snapshot failed', { cause });
    this.step = step;
    this.code = cause?.code;
  }
}

const FAILURE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/u;

export function typecheckDiagnosticFailureIdentifier(error, fallbackStep) {
  const step = error instanceof DiagnosticSnapshotError ? error.step : fallbackStep;
  // A failure is typed by its own code, else by the child exit or signal it
  // carries, else by its error class; UNKNOWN only when none of those exist.
  const name = typeof error?.name === 'string' && error.name !== 'Error' && /^[A-Za-z][A-Za-z0-9]{0,63}$/u.test(error.name)
    ? error.name : undefined;
  const code = Number.isInteger(error?.code) ? `EXIT_${error.code}`
    : typeof error?.code === 'string' && FAILURE_CODE.test(error.code) ? error.code
      : Number.isInteger(error?.exitCode) ? `EXIT_${error.exitCode}`
        : typeof error?.signal === 'string' && FAILURE_CODE.test(error.signal) ? error.signal
          : name ?? 'UNKNOWN';
  return `${step}:${code}`;
}

// The last stderr lines a failed child returned on the error itself; inherited
// child stderr is already in the log above the verdict.
const STDERR_TAIL_LINES = 20;

/** The thrown cause behind a `[typecheck-failure]` identifier: message, throw
 * site and each `cause`, so a failed preparation never reads as an opaque code. */
export function typecheckFailureDetail(error) {
  const describe = value => {
    if (!(value instanceof Error)) return { message: String(value) };
    const at = value.stack?.split('\n').find(line => /^\s+at /u.test(line))?.trim().replace(/^at /u, '');
    const stderr = typeof value.stderr === 'string' ? value.stderr
      : Buffer.isBuffer(value.stderr) ? value.stderr.toString('utf8') : '';
    const stderrTail = stderr.split(/\r?\n/u).filter(Boolean).slice(-STDERR_TAIL_LINES);
    return { name: value.name, message: value.message, ...(at ? { at } : {}), ...(stderrTail.length ? { stderrTail } : {}) };
  };
  const causes = [];
  for (let cause = error?.cause, seen = new Set([error]); cause != null && !seen.has(cause); cause = cause?.cause) {
    seen.add(cause);
    causes.push(describe(cause));
  }
  return { ...describe(error), ...(causes.length ? { causes } : {}) };
}

async function diagnosticStep(step, operation) {
  try { return await operation(); }
  catch (error) { throw new DiagnosticSnapshotError(step, error); }
}

async function gitPaths(args, cwd) {
  // Worker replicas can expose the entire UI tree as untracked. Stream NUL
  // records instead of imposing execFile's default 1 MiB output ceiling.
  const child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
  const paths = [];
  let pending = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    const records = (pending + chunk).split('\0');
    pending = records.pop();
    for (const path of records) if (path) paths.push(portable(path));
  });
  await new Promise((resolveExit, reject) => {
    child.once('error', reject);
    child.stdout.once('error', reject);
    child.once('close', (status, signal) => {
      if (status === 0) resolveExit();
      else reject(Object.assign(new Error('Git path inventory failed'), { code: signal ?? status }));
    });
  });
  if (pending) paths.push(portable(pending));
  return paths;
}

async function packageRoot(config, root) {
  let directory = dirname(config);
  while (inside(portable(relative(root, directory)))) {
    try {
      await readFile(resolve(directory, 'package.json'));
      return directory;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (directory === root) break;
    directory = dirname(directory);
  }
}

async function readSnapshot(path, projects) {
  let snapshot;
  try { snapshot = JSON.parse(await readFile(path, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    return;
  }
  if (JSON.stringify(snapshot?.projects) === JSON.stringify(projects)
    && snapshot?.diagnosticsByPath && typeof snapshot.diagnosticsByPath === 'object'
    && Object.values(snapshot.diagnosticsByPath).every(rows => Array.isArray(rows) && rows.every(row =>
      row && [row.line, row.column, row.code].every(value => Number.isSafeInteger(value) && value > 0)))) return snapshot;
}

// tsrs can stop before semantic checking on option/syntactic diagnostics.
// Exit 1 alone is insufficient: declaration emit errors can follow a full check.
/** @returns {{ kind: 'partition-not-checked' } | undefined} */
export function typecheckPartitionFailure(result) {
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  const codes = [...output.matchAll(/error TS(\d+):/gu)].map(match => Number(match[1]));
  // The incident also reached TS4082 (declaration visibility) before checking.
  // When tracing proves semantic progress, never infer a zero-file check.
  if (result.status === 1 && !/tsrs check file:.*begins/u.test(output)
    && codes.length > 0 && codes.every(code => (code >= 1000 && code < 2000)
      || (code >= 5000 && code < 7000) || code === 4082 || code === 18003)) {
    return { kind: 'partition-not-checked' };
  }
}

function collectDiagnostics(results, cwd, repoRoot) {
  const diagnosticsByPath = Object.create(null);
  const locations = new Set();
  const globalDiagnostics = new Set();
  for (const result of results) {
    if (result.error || result.signal || typecheckPartitionFailure(result) || ![0, 1, 2].includes(result.status)) return;
    let recognized = 0;
    let continuation = false;
    // Admission owns stderr too. Read diagnostic headers from both streams,
    // but only the compiler's stdout has a diagnostic-only format.
    for (const [stream, text] of [['stdout', result.stdout ?? ''], ['stderr', result.stderr ?? '']]) {
      for (const line of text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, '').split(/\r?\n/u)) {
        if (!line.trim()) continue;
        const row = compilerDiagnosticFromLine(line, cwd, repoRoot);
        if (row) {
          const key = `${row.file}:${location(row)}`;
          if (!locations.has(key)) {
            locations.add(key);
            (diagnosticsByPath[row.file] ??= []).push({ line: row.line, column: row.column, code: row.code });
          }
          recognized += 1;
          continuation = true;
        } else if (/^error TS\d+:/u.test(line)) {
          globalDiagnostics.add(line);
          recognized += 1;
          continuation = true;
        } else if (stream === 'stdout' && (!/^\s/u.test(line) || !continuation)) {
          return;
        }
      }
    }
    if ((result.status === 0) !== (recognized === 0)) return;
  }
  return { diagnosticsByPath, globalDiagnostics };
}

export function isCompleteTypecheckDiagnosticResult(result, cwd = process.cwd()) {
  return Boolean(collectDiagnostics([result], cwd, parse(cwd).root));
}

// This is an observation of the previous completed invocation, never a compiler
// allowance or a package-green verdict. Interrupted/partial runs don't replace it.
export async function createTypecheckDiagnosticRun({ projects, producers = [], cwd = process.cwd(), repoRoot } = {}) {
  const groups = new Map();
  const projectGroups = new Map();
  const producerResults = new Map();
  for (const project of projects) {
    const args = project.authoredArgs;
    if (args.some(arg => introspection.has(arg.toLowerCase()))) continue;
    const options = typecheckCompilerOptions(args, cwd);
    if ((!options?.noEmit && !options?.emitDeclarationOnly) || !options.configFilePath) continue;
    if (!repoRoot) {
      try { repoRoot = (await execute('git', ['rev-parse', '--show-toplevel'], { cwd })).stdout.trim(); }
      catch { break; } // External author projects without Git still compile normally.
    }
    const root = await packageRoot(options.configFilePath, repoRoot);
    if (!root) continue;
    let group = groups.get(root);
    if (!group) {
      const path = resolve(root, 'node_modules/.cache/typecheck/diagnostics.json');
      group = { root, path, projects: [], results: new Map() };
      groups.set(root, group);
    }
    group.projects.push(portable(relative(repoRoot, options.configFilePath)));
    projectGroups.set(project, group);
  }
  function collectGroup(group) {
    if (group.results.size !== group.projects.length || producerResults.size !== producers.length) return;
    return collectDiagnostics([...producerResults.values(), ...group.results.values()], cwd, repoRoot);
  }
  return {
    enabled: groups.size > 0,
    hasCompleteResults() {
      return [...groups.values()].every(group => collectGroup(group));
    },
    record(project, result) {
      if (producers.includes(project)) producerResults.set(project, result);
      else projectGroups.get(project)?.results.set(project, result);
    },
    async publish({ locationsOnly = false } = {}) {
      const reports = [];
      for (const group of groups.values()) {
        const collected = collectGroup(group);
        if (!collected) continue;
        const { diagnosticsByPath, globalDiagnostics } = collected;
        const globalDiagnosticDetails = [...globalDiagnostics].map(line => {
          const [, code, message] = /^error TS(\d+):\s*(.*)$/u.exec(line);
          return { code: Number(code), message: redactFailureDiagnostic(message, process.env) };
        });
        const globals = { globalDiagnostics: globalDiagnosticDetails.length, globalDiagnosticDetails };
        const completion = [...producerResults.values()].some(result => result.status > 0)
          ? 'complete with producer diagnostics' : 'complete';
        const projects = [...group.projects].sort();
        const packagePath = portable(relative(repoRoot, group.root)) || '.';
        if (locationsOnly) {
          reports.push({ package: packagePath, ...globals,
            locations: diagnosticLocations(diagnosticsByPath) });
          continue;
        }
        let previous = await diagnosticStep('snapshot-read', () => readSnapshot(group.path, projects));
        let baselineSource = previous ? 'local' : undefined;
        if (!previous) {
          const referencePath = `.project/plans/2026-10-17-coordination/qa/baselines/${packagePath === '.' ? 'root' : basename(group.root)}.json`;
          previous = await diagnosticStep('reference-read', () => readSnapshot(resolve(repoRoot, referencePath), projects));
          if (previous) baselineSource = `reference ${referencePath}`;
        }
        const baseline = Boolean(previous);
        // Git describes the checkout actually compiled. A replica may include
        // more untracked paths than the controller; attribution is conservative:
        // those extra paths cannot hide a newly introduced diagnostic.
        const [diffResult, untrackedResult] = await Promise.allSettled([
          diagnosticStep('git-diff', () => gitPaths(['diff', '--name-only', '-z', 'HEAD'], repoRoot)),
          diagnosticStep('git-untracked', () => gitPaths(['ls-files', '--others', '--exclude-standard', '-z', '--', packagePath], repoRoot)),
        ]);
        if (diffResult.status === 'rejected') throw diffResult.reason;
        if (untrackedResult.status === 'rejected') throw untrackedResult.reason;
        const touched = new Set([...diffResult.value, ...untrackedResult.value]);
        const locations = diagnosticLocations(diagnosticsByPath);
        const total = locations.length;
        const newInTouchedPaths = baseline ? compareTouchedTypecheckLocations({
          baseline: diagnosticLocations(previous.diagnosticsByPath), current: locations, paths: [...touched],
        }).added.length : 0;
        await diagnosticStep('snapshot-write', () => writeJsonAtomic(group.path, { projects, diagnosticsByPath, ...globals }));
        reports.push({ package: packagePath, path: group.path, baseline, baselineSource, completion,
          newInTouchedPaths: baseline ? newInTouchedPaths : null, total, ...globals });
      }
      return reports;
    },
  };
}
