#!/usr/bin/env node
// Says soon after landing whether generated files, types or tests broke, and which commit did it.
//   node scripts/landed/check.mjs --follow DIR       here: repeat rounds on the worker, land generated files, write DIR/LANDED.md
//   node scripts/landed/check.mjs --step NAME        on the worker, in its own clone: generated | types | tests, result as JSON
// The worker's clone keeps its Git data beside it (`git clone --separate-git-dir`): one generator refuses uncommitted
// inputs in a checkout that has a .git folder. The worker's address is `git config happier.landedWorker` (ssh arguments), its folder `happier.landedWorkerDir`.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const git = (...args) => {
  const run = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 30 });
  if (run.status !== 0) throw new Error(`git ${args[0]}: ${run.stderr || run.signal || run.error}`);
  return run.stdout;
};
const lines = text => text.split('\n').filter(Boolean);
const MINUTE = 60_000;
// The worker carries other people's work. A step and all it starts share one unit: whatever outgrows this memory is
// killed there, and nothing outlives the unit. Nothing starts when the disk has less than FREE_DISK left.
const LIMIT = ['MemoryMax=16G', 'MemorySwapMax=0', 'OOMPolicy=continue', 'OOMScoreAdjust=800', 'Nice=10', 'RuntimeMaxSec=4h'].flatMap(one => ['-p', one]);
const FREE_DISK = 9 * 2 ** 30;
const NOT_MEASURED = ['apps/ui']; // types left out until their memory use is known
const LAND_GENERATED = false; // until then the patch is only written beside LANDED.md
const TYPE_MINUTES = 20; // per round; the packages left over are first in the next one
const TESTS_PER_ROUND = 300; // so that a round stays near ten minutes; the others wait for the next rounds

/** Runs a shell command and returns its output, also when it fails. */
function sh(command, { cwd = root, env, minutes = 15 } = {}) {
  return new Promise(done => {
    const child = spawn('timeout', ['-k', '10', `${minutes}m`, 'sh', '-c', command], { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', text => { output += text; });
    child.on('exit', code => setTimeout(() => done({ code, output, reason: code === 124 ? `stopped after ${minutes} minutes` : tail(output) || `exit ${code}` }), 200));
    child.on('error', error => done({ code: null, output: '', reason: String(error) }));
  });
}

function needRoom() {
  const { bavail, bsize } = statfsSync(root);
  if (bavail * bsize < FREE_DISK) throw new Error(`only ${(bavail * bsize / 2 ** 30).toFixed(1)} GB disk free on the worker, ${FREE_DISK / 2 ** 30} GB must stay free`);
}

// ---------------------------------------------------------------- whose change was it

/** The landed commits after `from`, newest first, with the files each one changed. */
export function commitsSince(from, to) {
  return git('log', '--no-merges', '--name-only', '--format=%x01%H%x02%s%x02%(trailers:key=Lane,valueonly,separator=%x2C)%x02', `${from}..${to}`)
    .split('\x01').slice(1).map(entry => {
      const [sha, subject, lane, files] = entry.split('\x02');
      return { sha, subject, lane: lane.trim(), files: lines(files) };
    });
}

/** The files or package folders a source file imports, as path starts. */
export function importsOf(file, text) {
  const app = /^(apps\/[^/]+\/(?:sources|src))\//u.exec(file)?.[1];
  return [...text.matchAll(/(?:from|import|import\(|require\(|mock\()\s*['"]([^'"\n]+)['"]/gu)].flatMap(([, name]) => {
    if (name.startsWith('.')) return [posix.join(posix.dirname(file), name).replace(/\.[cm]?[jt]sx?$/u, '')];
    if (name.startsWith('@/') && app) return [`${app}/${name.slice(2)}`];
    const own = /^@happier-dev\/([^/]+)(?:\/(.+))?$/u.exec(name);
    if (!own) return [];
    const folder = own[1].startsWith('plugins-') ? `packages/plugins/${own[1].slice(8)}` : `packages/${own[1]}`;
    return [own[2] ? `${folder}/src/${own[2]}` : `${folder}/src/index`];
  });
}
const meets = (path, start) => path === start || path.startsWith(`${start}.`) || path.startsWith(`${start}/index.`);

export function likelyCommit(file, commits, read = path => readFileSync(join(root, path), 'utf8')) {
  const say = (commit, why) => ({ sha: commit.sha.slice(0, 11), subject: commit.subject, lane: commit.lane, why });
  const own = commits.find(commit => commit.files.includes(file));
  if (own) return say(own, 'changed this file');
  let imports = [];
  try { imports = importsOf(file, read(file)); } catch { /* the file is gone or not in the repository */ }
  const near = commits.find(commit => commit.files.some(path => imports.some(start => meets(path, start))));
  if (near) return say(near, 'changed a file it imports');
  const packages = new Set(imports.map(start => /^packages\/(?:plugins\/)?[^/]+\//u.exec(start)?.[0]).filter(Boolean));
  const dependency = commits.find(commit => commit.files.some(path => [...packages].some(start => path.startsWith(start))));
  if (dependency) return say(dependency, 'changed a package it imports');
  return commits.length ? { why: `one of ${commits.length} commits ${commits.at(-1).sha.slice(0, 11)}..${commits[0].sha.slice(0, 11)}` } : undefined;
}

// ---------------------------------------------------------------- the three steps
// Each returns { failures: Map(key -> { file, text, folder?, from? }), notRun: [text], notes: [text], keep?: failure => boolean, again? }.
// `again` names what still has to run, with the last revision at which it had run; such failures are searched `from` there.

/** Installs again only when what decides about dependencies has changed. */
async function install(state, sha) {
  const inputs = "pnpm-lock.yaml pnpm-workspace.yaml patches ':(glob)**/package.json' package.json";
  if (state.installed && existsSync(join(root, 'node_modules/.modules.yaml')) && (await sh(`git diff --quiet ${state.installed} ${sha} -- ${inputs}`)).code === 0) return;
  // The packages' own install scripts refuse outdated generated files, which the generated step repairs.
  const run = await sh('pnpm install --frozen-lockfile', { env: { HAPPIER_INSTALL_SCOPE: 'none' } });
  if (run.code !== 0) throw new Error(`pnpm install: ${run.reason}`);
  needRoom();
  state.installed = sha;
}

async function generated() {
  const { writeGenerated } = await import('./generated.mjs');
  const { failed, changed } = await writeGenerated({ log: line => console.error(line) });
  const safe = changed.filter(path => !failed.some(({ writes }) => writes.some(start => path.startsWith(start))));
  let patch = '';
  if (safe.length) {
    git('add', '--intent-to-add', '--', ...safe);
    patch = git('diff', '--binary', '--no-ext-diff', 'HEAD', '--', ...safe);
    git('reset', '--quiet');
  }
  return { patch, changed: safe, notRun: [], notes: [`${safe.length} generated files were out of date`],
    failures: new Map(failed.map(({ name, reason }) => [`${name}: ${reason}`, { file: /(?:apps|packages|scripts)\/[\w./@-]+\.\w+/u.exec(reason)?.[0], text: `generator ${name}: ${reason}` }])) };
}

const tail = output => lines(output).filter(line => !/^\s*at |ELIFECYCLE|^\[typescript\]/u.test(line)).slice(-3).join(' | ').slice(0, 400);
const DIAGNOSTIC = /^(?:(.+?)\((\d+),\d+\): )?error (TS\d+): (.*)$/u;

/** The compiler's messages in one output; file names become repository paths, line numbers stay out of the key. */
export function diagnostics(output, folder) {
  const found = new Map();
  for (const line of output.split('\n')) {
    const match = DIAGNOSTIC.exec(line.replace(/\u001b\[[\d;]*m/gu, ''));
    if (!match) continue;
    const file = !match[1] ? `${folder}/tsconfig.json` : match[1].startsWith('/') ? posix.relative(root, match[1]) : posix.join(folder, match[1]);
    found.set(`${file} ${match[3]} ${match[4]}`, { file, text: `${file}(${match[2] ?? 1}): ${match[3]}: ${match[4].slice(0, 300)}` });
  }
  return found;
}

const FIRST = ['packages/protocol', 'apps/cli', 'apps/server', 'apps/ui'];

/** The packages whose types can differ after a change: the changed ones and all that depend on them. No change list means all. */
export function packagesToCheck(packages, changed) {
  // These three read each other's sources without naming each other as dependencies.
  const apps = ['apps/cli', 'apps/server', 'apps/ui'];
  const everything = !changed || changed.some(path => /^(?:[^/]+\.(?:json|ya?ml)|patches\/.*|scripts\/workspaces\/.*)$/u.test(path));
  const found = new Set(packages.filter(({ folder }) => everything || changed.some(path => path.startsWith(`${folder}/`))));
  for (const one of found) for (const other of packages) if (other.uses.includes(one.name)) found.add(other); // a Set visits what is added on the way
  if (found.size) for (const one of packages) if (apps.includes(one.folder)) found.add(one);
  const place = ({ folder }) => (FIRST.indexOf(folder) + FIRST.length + 1) % (FIRST.length + 1);
  return [...found].sort((a, b) => place(a) - place(b));
}

async function types({ sha, previous }) {
  const packages = lines(git('ls-files', ...['apps/*', 'packages/*', 'packages/plugins/*'].map(path => `:(glob)${path}/package.json`))).map(path => {
    const manifest = JSON.parse(readFileSync(join(root, path), 'utf8'));
    return { folder: posix.dirname(path), name: manifest.name, checked: Boolean(manifest.scripts?.typecheck),
      uses: Object.keys({ ...manifest.dependencies, ...manifest.devDependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies }) };
  });
  const changed = previous?.sha && lines(git('diff', '--name-only', previous.sha, sha));
  // The packages' own scripts want these few to be current. They take seconds; the generated step does the rest.
  const { writeGenerated } = await import('./generated.mjs');
  if (existsSync(join(root, 'packages/protocol/scripts'))) await writeGenerated({ groups: 2 });
  const waiting = packages.filter(({ folder }) => folder in (previous?.again ?? {}));
  const touched = packagesToCheck(packages, changed);
  const due = new Set([...touched.filter(({ folder }) => FIRST.includes(folder)), ...waiting, ...touched].filter(({ checked, folder }) => checked && !NOT_MEASURED.includes(folder)));
  const failures = new Map();
  const notRun = NOT_MEASURED.map(folder => `types of ${folder}: not measured yet`);
  const again = {};
  const peaks = [];
  const begun = Date.now();
  for (const { folder } of due) {
    const from = previous?.again && folder in previous.again ? previous.again[folder] : previous?.sha ?? null;
    if (Date.now() - begun > TYPE_MINUTES * MINUTE) { again[folder] = from; continue; }
    const started = Date.now();
    const run = await sh('pnpm --silent run typecheck', { cwd: join(root, folder), minutes: 90 });
    const found = diagnostics(run.output, folder);
    for (const [key, failure] of found) if (!failures.has(key)) failures.set(key, { ...failure, folder, from });
    for (const [, project, size] of run.output.matchAll(/^\[typescript\] \{"project":"([^"]+)".*"maxRssKiB":(\d+)/gmu)) peaks.push([size / 2 ** 20, `${folder} ${basename(project)}`]);
    console.error(`exit ${run.code}  ${((Date.now() - started) / 1000).toFixed(1)} s  ${found.size} errors  ${folder}  ${peaks.filter(([, name]) => name.startsWith(`${folder} `)).map(([size, name]) => `${name.split(' ')[1]} ${size.toFixed(1)} GB`).join(', ')}`);
    // The compiler runner says itself when a project did not get to its end. A failure without any message never got to the compiler.
    const broken = /^\[typecheck-failure\] (?!.*reason=compiler-exit).*$/mu.exec(run.output)?.[0];
    if (run.code === 0 || (found.size && !broken && ![75, 124, 137].includes(run.code))) continue;
    again[folder] = from;
    notRun.push(`types of ${folder}: ${broken ?? run.reason}`);
  }
  const left = Object.keys(again).length - (notRun.length - NOT_MEASURED.length);
  if (left) notRun.push(`types of ${left} packages: they wait for the next round`);
  const ran = new Set([...due].map(({ folder }) => folder).filter(folder => !(folder in again)));
  const folders = new Set(packages.map(({ folder }) => folder));
  const largest = peaks.sort((a, b) => b[0] - a[0])[0];
  return { failures, notRun, again, notes: [`${ran.size} packages read`, ...(largest ? [`largest ${largest[1]} ${largest[0].toFixed(1)} GB`] : [])],
    keep: failure => folders.has(failure.folder) && !ran.has(failure.folder) };
}

const SOURCE = /\.[cm]?[jt]sx?$/u;
const TEST = /\.(?:test|spec)\.[cm]?tsx?$/u;

/** Test files from nearest to farthest: a changed test, then tests that import a changed file, then through one more file, ... */
export function nearestTests(changed, files, read) {
  const byStem = new Map(files.map(file => [file.replace(/(?:\.(?:web|native|ios|android))?\.[cm]?[jt]sx?$/u, ''), []]));
  for (const file of files) byStem.get(file.replace(/(?:\.(?:web|native|ios|android))?\.[cm]?[jt]sx?$/u, '')).push(file);
  const importers = new Map();
  for (const file of files) {
    for (const start of importsOf(file, read(file))) {
      for (const target of byStem.get(start) ?? byStem.get(`${start}/index`) ?? []) importers.set(target, [...importers.get(target) ?? [], file]);
    }
  }
  const seen = new Set(changed);
  for (const file of seen) for (const next of importers.get(file) ?? []) seen.add(next); // a Set visits what is added on the way
  const known = new Set(files);
  return [...seen].filter(file => TEST.test(file) && known.has(file));
}

async function tests({ sha, previous }) {
  const files = lines(git('ls-files', 'apps', 'packages')).filter(path => SOURCE.test(path) && existsSync(join(root, path)));
  const known = new Set(files);
  // No run of everything: a test is due when something near it changes.
  if (!previous?.sha) return { failures: new Map(), notRun: ['tests: not run yet, they start with the next change'], notes: [], ran: {} };
  const near = nearestTests(lines(git('diff', '--name-only', previous.sha, sha)), files, path => readFileSync(join(root, path), 'utf8'));
  const open = Object.values(previous.failures).map(failure => failure.file);
  const due = [...new Set([...open, ...near, ...previous.again ?? []])].filter(file => known.has(file));
  const chosen = due.slice(0, TESTS_PER_ROUND);
  const again = due.slice(TESTS_PER_ROUND);
  // A failure is somebody's only when the same file ran before, or did not exist.
  const before = new Set(lines(git('ls-tree', '-r', '--name-only', previous.sha, 'apps', 'packages')));
  const from = file => previous.ran?.[file] ?? (before.has(file) ? null : previous.sha);
  const failures = new Map();
  const notRun = [];
  const ran = new Set();
  const groups = Map.groupBy(chosen, file => /^(?:apps|packages)\/(?:plugins\/)?[^/]+/u.exec(file)[0]);
  const out = mkdtempSync(join(tmpdir(), 'landed-tests-'));
  for (const [folder, group] of groups) {
    const report = join(out, `${folder.replaceAll('/', '-')}.json`);
    const config = existsSync(join(root, folder, 'vitest.config.ts')) ? 'vitest.config.ts' : join(root, 'vitest.config.ts');
    if (folder === 'apps/cli') {
      // Its tests need two native programs. The launcher owns their recipe, which returns at once when they are current.
      const built = await sh(`bash -c "$(sed -n '/^build_native() {/,/^}/p' apps/stack/bin/hstack-exec); build_native"`, { minutes: 30 });
      if (built.code !== 0) { notRun.push(`${group.length} test files of ${folder}: native programs: ${built.reason}`); again.push(...group); continue; }
      needRoom();
    }
    const prepare = folder === 'apps/server' ? 'pnpm --silent run test:prepare && ' : folder === 'apps/ui' ? 'node scripts/prepareUiBrowserBundles.mjs && ' : '';
    const run = await sh(`${prepare}node ${join(root, 'node_modules/vitest/vitest.mjs')} run --config ${config} --passWithNoTests --reporter=json --outputFile=${report} ${
      group.map(file => `'${posix.relative(folder, file)}'`).join(' ')}`, { cwd: join(root, folder), minutes: 10 });
    if (!existsSync(report)) {
      notRun.push(`${group.length} test files of ${folder}: ${run.reason}`);
      again.push(...group);
      continue;
    }
    for (const suite of JSON.parse(readFileSync(report, 'utf8')).testResults) {
      const file = posix.relative(root, suite.name);
      ran.add(file);
      const failed = suite.assertionResults.filter(({ status }) => status === 'failed');
      if (!failed.length && suite.status === 'failed') failed.push({ fullName: 'does not load', failureMessages: [suite.message] });
      for (const { fullName, failureMessages } of failed) {
        failures.set(`${file} ${fullName}`, { file, from: from(file), text: `${file}: ${fullName}: ${lines(failureMessages?.[0] ?? '')[0]?.slice(0, 300) ?? ''}` });
      }
    }
    console.error(`${folder}: ${group.length} test files, exit ${run.code}`);
  }
  if (due.length > chosen.length) notRun.push(`${due.length - chosen.length} test files wait for the next rounds`);
  rmSync(out, { recursive: true, force: true });
  // Integration files are not in the unit configuration, so they never ran and are not named as such.
  return { failures, notRun, again, ran: { ...previous.ran, ...Object.fromEntries([...ran].map(file => [file, sha])) }, notes: [`${ran.size} test files near the last changes`], keep: failure => known.has(failure.file) && !ran.has(failure.file) };
}

// ---------------------------------------------------------------- one step on the worker

/** Compares with the step's previous completed run. A step that could not run keeps what was known. */
export function compare(previous, result, sha, name) {
  const open = {};
  for (const [key, failure] of Object.entries(previous?.failures ?? {})) if (result.keep?.(failure)) open[key] = { ...failure, fresh: false };
  const events = [];
  const ranges = new Map();
  for (const [key, { file, text, folder, from = previous?.sha ?? null }] of result.failures) {
    const known = previous?.failures?.[key];
    if (known) { open[key] = { ...known, text, folder, fresh: false }; continue; }
    if (!ranges.has(from)) ranges.set(from, commitsSince(from ?? lines(git('rev-list', '--max-count=300', sha)).at(-1), sha));
    open[key] = { file, text, folder, since: sha.slice(0, 11), fresh: Boolean(from), known: Boolean(from), by: likelyCommit(file ?? '', ranges.get(from)) };
    if (from) events.push(`NEW ${name} ${text} <- ${by(open[key].by)}`);
  }
  for (const [key, failure] of Object.entries(previous?.failures ?? {})) if (!open[key]) events.push(`GONE ${name} ${failure.text}`);
  return { failures: open, events };
}
const by = commit => !commit ? 'unknown' : commit.sha ? `${commit.sha} ${commit.subject}${commit.lane ? ` (Lane: ${commit.lane})` : ''}, ${commit.why}` : commit.why;

async function step(name) {
  const stateFile = join(root, '../state.json');
  const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
  const sha = git('rev-parse', 'HEAD').trim();
  const previous = state[name];
  const started = Date.now();
  let entry = previous;
  let events = [];
  let patch = '';
  if (previous?.sha !== sha || previous.stopped || Object.keys(previous.again ?? {}).length) {
    try {
      needRoom();
      await install(state, sha);
      const result = await { generated, types, tests }[name]({ sha, previous });
      patch = result.patch ?? '';
      const compared = compare(previous, result, sha, name);
      events = compared.events;
      entry = { sha, again: result.again, ran: result.ran, failures: compared.failures, notRun: result.notRun, notes: result.notes };
    } catch (error) {
      entry = { ...previous, stopped: true, notRun: [`${name}: ${error.message}`] };
    }
    Object.assign(entry, { seen: sha, at: new Date().toISOString(), seconds: Math.round((Date.now() - started) / 1000) });
    state[name] = entry;
    writeFileSync(`${stateFile}.new`, JSON.stringify(state));
    renameSync(`${stateFile}.new`, stateFile);
  }
  process.stdout.write(JSON.stringify({ state, events, patch, changed: patch ? entry.notes : [] }));
}

/** Starts a step inside LIMIT. The unit is named after the folder, so a second one cannot start beside it. */
function limited(name) {
  const env = { LANDED_CHECK_LIMITED: '1', HSTACK_RUNNING: 'worker', CI: 'true', HAPPIER_TYPESCRIPT_CLI_MEASURE_RSS: '1', PATH: process.env.PATH, TMPDIR: tmpdir() };
  const run = spawnSync('systemd-run', ['--user', '--quiet', '--collect', '--wait', '--pipe', '--slice=happier-jobs.slice', `--unit=landed-check-${basename(dirname(root))}`, ...LIMIT,
    '-p', `WorkingDirectory=${root}`, ...Object.entries(env).flatMap(([key, value]) => ['-E', `${key}=${value}`]), process.execPath, fileURLToPath(import.meta.url), '--step', name], { stdio: 'inherit' });
  process.exitCode = run.status ?? 1;
}

// ---------------------------------------------------------------- the loop on this host

export function render(state, { landing, restart }) {
  const out = ['# What has landed on v0.3: generated files, types, tests', ''];
  for (const name of ['types', 'generated', 'tests']) {
    const entry = state[name];
    if (!entry?.sha) { out.push(`- **${name}**: not run yet`); continue; }
    const count = Object.keys(entry.failures ?? {}).length;
    const verdict = entry.notRun?.length ? `NOT COMPLETE, ${count} failures known` : count ? `${count} failures` : 'green';
    out.push(`- **${name}**: ${verdict} at ${entry.sha.slice(0, 11)}, ${entry.at.slice(0, 16).replace('T', ' ')} UTC, ${entry.seconds} s${entry.notes ? ` (${entry.notes.join(', ')})` : ''}`);
  }
  if (landing) out.push(`- ${landing}`);
  const rows = ['generated', 'types', 'tests'].flatMap(name => Object.values(state[name]?.failures ?? {}));
  const show = (title, list) => { if (list.length) out.push('', `## ${title} (${list.length})`, ...list.map(({ text, by: commit, known }) => `- ${text}\n  ${known ? 'likely' : 'not known whether it was there before; nearest change:'} ${by(commit)}`)); };
  show('New in the last round', rows.filter(({ fresh }) => fresh));
  const gaps = ['generated', 'types', 'tests'].flatMap(name => state[name]?.notRun ?? []);
  if (gaps.length) out.push('', '## Not run', ...gaps.map(gap => `- not run: ${gap}`));
  show('Older, or seen for the first time', rows.filter(({ fresh }) => !fresh));
  return `${[...out, '', restart].join('\n')}\n`;
}

async function follow(folder) {
  const option = name => git('config', '--get', name).trim();
  const [worker, home] = [option('happier.landedWorker'), option('happier.landedWorkerDir')];
  const restart = 'Restart: `systemctl --user restart landed-check` on the development host; its output: `journalctl --user -u landed-check`.';
  mkdirSync(folder, { recursive: true });
  let landing = '';
  let state = {};
  const publish = () => {
    writeFileSync(join(folder, 'LANDED.md.new'), render(state, { landing, restart }));
    renameSync(join(folder, 'LANDED.md.new'), join(folder, 'LANDED.md'));
  };
  const remote = async (name, before) => {
    const errors = join(folder, `landed-${name}.err`);
    const inner = `cd ${home}/repo && export PATH=${home}/bin:$PATH TMPDIR=${home}/tmp && ${before} exec node scripts/landed/check.mjs --step ${name}`;
    const run = await sh(`ssh -o BatchMode=yes -o ServerAliveInterval=30 ${worker} ${quote(inner)} 2>${quote(errors)}`, { minutes: 250 });
    try { return JSON.parse(run.output); } catch { throw new Error(`${name}: ${tail(readFileSync(errors, 'utf8')) || run.reason}`); }
  };
  for (;;) {
    const started = Date.now();
    for (const name of ['types', 'generated', 'tests']) {
      const now = new Date().toISOString().slice(0, 16);
      try {
        const room = `test $(df -B1 --output=avail . | tail -1) -ge ${FREE_DISK} || { echo "less than ${FREE_DISK / 2 ** 30} GB disk free on the worker" >&2; exit 1; };`;
        const newest = 'git fetch -q --no-tags origin +refs/heads/v0.3:refs/remotes/origin/v0.3 && { test $(git rev-parse HEAD) = $(git rev-parse origin/v0.3) || { git checkout -qf --detach origin/v0.3 && git clean -fdq; }; } &&';
        const result = await remote(name, `${room} rm -rf ${home}/tmp/*; ${name === 'types' ? newest : ''}`);
        state = result.state;
        if (result.events.length) appendFileSync(join(folder, 'LANDED.log'), result.events.map(event => `${now} ${event}\n`).join(''));
        if (result.patch) landing = land(result, now, folder);
      } catch (error) {
        state[name] = { ...state[name], at: new Date().toISOString(), seconds: 0, notRun: [error.message] };
        publish();
        break;
      }
      publish();
    }
    await new Promise(next => setTimeout(next, Math.max(5_000, MINUTE - (Date.now() - started))));
  }
}
const quote = text => `'${text.replaceAll("'", "'\\''")}'`;

function land({ patch, changed }, now, folder) {
  if (!LAND_GENERATED) {
    writeFileSync(join(folder, 'generated.patch'), patch);
    return `${changed.join()}; not landed, the patch is generated.patch beside this file`;
  }
  const dir = mkdtempSync(join(tmpdir(), 'landed-generated-'));
  writeFileSync(join(dir, 'patch'), patch);
  writeFileSync(join(dir, 'message'), 'chore(generated): refresh generated files\n\nLane: LANDED-CHECK\n');
  const run = spawnSync(process.execPath, [join(root, 'scripts/git/commitFromPrivateIndex.mjs'), '--message-file', join(dir, 'message'), '--patch-file', join(dir, 'patch')], { cwd: root, encoding: 'utf8' });
  rmSync(dir, { recursive: true, force: true });
  const text = run.status === 0 ? `generated files landed ${now} UTC (${changed.join()})` : `generated files NOT landed ${now} UTC, next round tries again: ${tail(run.stderr)}`;
  appendFileSync(join(folder, 'LANDED.log'), `${now} ${text}\n`);
  return text;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, value] = process.argv.slice(2);
  if (mode === '--step' && ['generated', 'types', 'tests'].includes(value)) await (process.env.LANDED_CHECK_LIMITED ? step : limited)(value);
  else if (mode === '--follow' && value) await follow(resolve(value));
  else { console.error(`Usage: ${basename(process.argv[1])} --follow DIR | --step generated|types|tests`); process.exitCode = 1; }
}
