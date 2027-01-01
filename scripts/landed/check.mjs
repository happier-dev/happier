#!/usr/bin/env node
// Says soon after landing whether generated files, types or tests broke, and which commit did it.
//   node scripts/landed/check.mjs --follow DIR       repeat rounds on the worker, write DIR/LANDED.md and its lists
//   node scripts/landed/check.mjs --step generated   on the worker, in its own clone, results as JSON lines
// Types and tests need no clone: their loops ask for one run after the other through the launcher, which finds a worker
// with room. Types are read where the generated files were last up to date, because some checks refuse outdated ones.
// Settings (git config, in the checkout that follows):
//   happier.landedWorker      ssh arguments, or `here`      happier.landedWorkerDir   its folder, with the clone in `repo`
//                             these four are for the generated files only
//   happier.landedMemory      memory limit, 16G             happier.landedDisk        GB of disk that must stay free, 9
//   happier.landedNote        first line of LANDED.md, such as why a step pauses
//   happier.landedSteps       which steps, all of them      happier.landedLands       `generated`: land what is out of date
// The clone keeps its Git data beside it (`git clone --separate-git-dir`): one generator refuses uncommitted inputs in a
// checkout that has a .git folder.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire, SourceMap } from 'node:module';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { integrationSetups, noneRan, testScriptSetups } from './namedTests.mjs';
import { writeOwnLine } from './ownLine.mjs';
import { isIntegrationTestFile } from '../../apps/stack/scripts/utils/test/test_paths.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const git = (...args) => {
  const run = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 30 });
  if (run.status !== 0) throw new Error(`git ${args[0]}: ${run.stderr || run.signal || run.error}`);
  return run.stdout;
};
const lines = text => text.split('\n').filter(Boolean);
const packageOf = file => /^(?:apps|packages)\/(?:plugins\/)?[^/]+/u.exec(file ?? '')?.[0] ?? 'the repository';
const inTests = ({ file = '' }) => /\.(?:test|spec|testkit)\.|\/(?:__tests__|__fixtures__|testkit|fixtures)\//u.test(file);
const MINUTE = 60_000;
// The worker carries other people's work. A step and all it starts share one unit: whatever outgrows this memory is
// killed there, and nothing outlives the unit. Nothing starts or goes on when the disk has less than FREE_DISK left.
const LIMIT = [`MemoryMax=${process.env.LANDED_MEMORY || '16G'}`, 'MemorySwapMax=0', 'OOMPolicy=continue', 'OOMScoreAdjust=800', 'Nice=10', 'RuntimeMaxSec=12h'].flatMap(one => ['-p', one]);
const FREE_DISK = (process.env.LANDED_DISK || 9) * 2 ** 30;
const NEWEST = 'refs/remotes/origin/v0.3';
const CURRENT = 'refs/p03/generated-current'; // the newest source with the generated files made from it: repo-dev runs it
const FIRST_LOOK = 'c8fdbfb2cad'; // the last revision whose types were read before this tool
// Each of these has a loop of its own: Server's five minutes don't wait for the App's half hour, and Protocol, which every
// other package reads, doesn't wait for the round that all others share. The SDK builds half of the packages first, which
// a slow worker did not manage in the time one package has there. The launcher gives the apps and the tests a large place.
// They go before the runs that wait: what they find late, others have built upon. On 31 December 2026 five builds were red
// for it while the readings waited 33 to 44 minutes, and with one hour's lead they still waited 31 to 70 the day after.
const APPS = ['apps/server', 'apps/ui', 'apps/cli'];
export const LARGE = [...APPS, 'packages/tests', 'packages/protocol', 'packages/sdk'];
const LONGEST = 90; // minutes for a run of several packages: what it did not begin is the next one's
// Who builds needs these at one commit. So each reads that one first, and on its own newer ones until all have.
const BUILT = ['apps/cli', 'packages/protocol', 'packages/sdk', undefined];
const MEASURED = '--queue-first=always --env=CI=true --env=HAPPIER_TYPESCRIPT_CLI_MEASURE_RSS=1';
const TEST_PLACES = 6; // loops of the ordinary tests: each takes its next files when its own are through, not when the slowest is
const TESTS_AT_ONCE = 20; // files in one run of Vitest, with two processes: the workers have other work
const INTEGRATION_AT_ONCE = 5; // one such file can take nine minutes
const MANY_FILES = 20; // from 24 to 29 December 2026 only a setting or an import that reached a whole package gave one message in so many files
const OWN_LANE = 'LANDED-CHECK';
// Each kind has a loop of its own, so that one that waits long for its place, such as Docker, holds up no other. How many
// files a round of it takes: new ones, a quarter of them the oldest, and repeated ones.
// The contracts with the database share one run: to start and fill the database costs more than most of them.
const KINDS = { ordinary: [80, 20], integration: [12, 3], core: [4, 1], agents: [4, 1], stress: [2, 1], database: [1000, 1000], large: [2, 3] };

/** Runs a shell command and returns its output, also when it fails. The two streams come mixed, but only in whole lines. */
function sh(command, { cwd = root, env, minutes = 15, onLine } = {}) {
  return new Promise(done => {
    const child = spawn('timeout', ['-k', '10', `${minutes}m`, 'sh', '-c', command], { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    const said = [];
    for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on('line', onLine ?? (line => said.push(line)));
    child.on('close', code => {
      const output = said.join('\n');
      done({ code, output, reason: code === 124 ? `stopped after ${minutes} minutes` : tail(output) || `exit ${code}` });
    });
    child.on('error', error => done({ code: null, output: '', reason: String(error) }));
  });
}

function needRoom() {
  const { bavail, bsize } = statfsSync(root);
  if (bavail * bsize < FREE_DISK) throw new Error(`stopped: disk, only ${(bavail * bsize / 2 ** 30).toFixed(1)} GB disk free on the worker, ${FREE_DISK / 2 ** 30} GB must stay free`);
}

// ---------------------------------------------------------------- whose change was it

/** The landed commits after `from`, newest first, with the files each one changed. Those of this check are left out: they hold
 *  only generated files, and the change behind these is in a commit before them. */
export function commitsSince(from, to) {
  return git('log', '--no-merges', '--name-only', '--format=%x01%H%x02%s%x02%(trailers:key=Lane,valueonly,separator=%x2C)%x02', `${from}..${to}`)
    .split('\x01').slice(1).map(entry => {
      const [sha, subject, lane, files] = entry.split('\x02');
      return { sha, subject, lane: lane.trim(), files: lines(files) };
    }).filter(({ lane }) => lane !== OWN_LANE);
}

/** The files or package folders a source file imports, as path starts. */
export function importsOf(file, text) {
  const app = /^(apps\/[^/]+\/(?:sources|src))\//u.exec(file)?.[1];
  return [...text.matchAll(/(?:from|import|import\(|require\(|mock\()\s*['"]([^'"\n]+)['"]/gu)].flatMap(([, name]) => {
    if (name.startsWith('.')) return [posix.join(posix.dirname(file), name).replace(/\.[cm]?[jt]sx?$/u, '')];
    if (name.startsWith('@/') && app) return [`${app}/${name.slice(2)}`];
    // Elsewhere only a tsconfig knows where these lead. All of them lead into the apps, so each app counts as read.
    if (/^@(?:happier-tests)?\//u.test(name)) return ['apps/cli', 'apps/server', 'apps/ui'];
    const own = /^@happier-dev\/([^/]+)(?:\/(.+))?$/u.exec(name);
    if (!own) return [];
    const folder = own[1].startsWith('plugins-') ? `packages/plugins/${own[1].slice(8)}` : `packages/${own[1]}`;
    return [own[2] ? `${folder}/src/${own[2]}` : `${folder}/src/index`];
  });
}
const meets = (path, start) => path === start || path.startsWith(`${start}.`) || path.startsWith(`${start}/index.`);

export function likelyCommit(file, commits, read = path => readFileSync(join(root, path), 'utf8'), otherwise) {
  const say = (commit, why) => ({ sha: commit.sha.slice(0, 11), subject: commit.subject, lane: commit.lane, why });
  const folder = file.endsWith('/');
  const own = commits.find(commit => commit.files.some(path => path === file || folder && path.startsWith(file)));
  if (own) return say(own, folder ? 'changed this package' : 'changed this file');
  let imports = [];
  try { imports = importsOf(file, read(file)); } catch { /* the file is gone or not in the repository */ }
  const near = commits.find(commit => commit.files.some(path => imports.some(start => meets(path, start))));
  if (near) return say(near, 'changed a file it imports');
  if (otherwise) return otherwise(file); // for a first look, anything farther away is a guess
  const packages = new Set(imports.map(start => /^packages\/(?:plugins\/)?[^/]+\//u.exec(start)?.[0]).filter(Boolean));
  const dependency = commits.find(commit => commit.files.some(path => [...packages].some(start => path.startsWith(start))));
  if (dependency) return say(dependency, 'changed a package it imports');
  return commits.length ? { why: `one of ${commits.length} commits ${commits.at(-1).sha.slice(0, 11)}..${commits[0].sha.slice(0, 11)}` } : undefined;
}

// ---------------------------------------------------------------- the steps
// Each changes its own `entry` of the state and calls `tell` whenever something is finished, so that a stop loses only
// what is running. An entry holds the revision it was read at and { key: { file, text, folder?, since, known, by } }.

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

async function generated({ entry, sha, tell }) {
  if (entry.sha === sha) return;
  const { writeGenerated } = await import('./generated.mjs');
  const started = Date.now();
  const times = [];
  const { failed, changed } = await writeGenerated({ log: line => { console.error(line); times.push(line); } });
  const longest = times.map(line => /([\d.]+) s  (.+)$/u.exec(line)).sort((a, b) => b[1] - a[1])[0];
  const safe = changed.filter(path => !failed.some(({ writes }) => writes.some(start => path.startsWith(start))));
  if (safe.length) git('add', '--intent-to-add', '--', ...safe);
  const patches = Object.fromEntries(safe.map(path => [path, git('diff', '--binary', '--no-ext-diff', 'HEAD', '--', path)]));
  if (safe.length) git('reset', '--quiet');
  const failures = new Map(failed.map(({ name, reason, file }) => [`${name}: ${reason}`, { file: file ?? /(?:apps|packages|scripts)\/[\w./@-]+\.\w+/u.exec(reason)?.[0], text: `generator ${name}: ${reason}` }]));
  const events = compare(entry, { failures }, sha, 'generated');
  // The website and the docs are built from these files alone. No package or app needs them. A script without a listed file
  // writes what Git ignores and the packages read.
  const ofSite = ({ writes }) => writes.length > 0 && writes.every(start => /^apps\/(?:website|docs)\//u.test(start));
  const missing = { needed: failed.filter(one => !ofSite(one)).map(({ name }) => name), site: [...new Set(failed.filter(ofSite).map(({ name }) => name))] };
  Object.assign(entry, { sha, missing, notes: [`${safe.length} generated files were out of date`, `${Math.round((Date.now() - started) / 1000)} s${longest ? `, longest ${longest[2]} ${longest[1]} s` : ''}`] });
  tell({ events, patches });
}

/** Why something failed: its first line that names an error, and how it ended. */
function tail(output) {
  const told = lines(output.replace(/\u001b\[[\d;]*m/gu, '')).filter(line => !/^\s*at |ELIFECYCLE|^\[typescript\]|^Entrypoints: /u.test(line));
  const at = told.findIndex(line => /(?:^|\s)\[?\w*Error\]?: |Cannot find |ERR_/u.test(line));
  // What an error names stands right below it; other programs may speak after it.
  return [...new Set(at < 0 ? told.slice(-3) : [told[at].trim().slice(0, 250), ...told.slice(at + 1, at + 4), told.at(-1)])].join(' | ').slice(0, 600);
}
/** The first line of a failure. When a command failed, what it said last follows that line, and the page is read by everybody. */
function cause(message) {
  const [first = '', ...rest] = lines(message);
  const said = first.startsWith('Command failed') || first.startsWith('Error: Command failed') ? rest.filter(line => !/^\s*at /u.test(line)).slice(-3) : [];
  return [first, ...said].map(line => line.trim().replace(/\w+:\/\/\S+|\b\d+(?:\.\d+){3}(?::\d+)?\b/gu, '[address]').slice(0, 300)).join(' | ');
}
/** Errors that belong to no test. Vitest names them only in its text. */
function strayErrors(output) {
  const [, text = ''] = output.replace(/\u001b\[[\d;]*m/gu, '').split(/^⎯+ Unhandled Errors ⎯+$/mu);
  return text.split(/^⎯+ .+ ⎯+$/mu).slice(1).map(one => {
    const file = /originated in "([^"]+)"|while running test file (\S+?)\.?$/mu.exec(one);
    return { file: file?.[1] ?? file?.[2] ?? '', text: /^Caused by: (.*)$/mu.exec(one)?.[1] ?? lines(one)[0] ?? '' };
  });
}
const WORKER = /\/[^\s"'()]*?\/(?:run\/runs\/[^/]+|installed-[^/]+)\/(?:[^\s"'()]*?happier-workspace-capture[^/]+\/repo\/)?/gu; // a run's own folder, or the packages it shares, or the copy a build is made in
const DIAGNOSTIC = /^(?:(.+?)\((\d+),\d+\): )?error (TS\d+): (.*)$/u;

/** The compiler's messages in one output; file names become repository paths, line numbers stay out of the key. An error that
 *  stops the declaration of a file gives a line to each file that imports it (TS6305). Only its own line says what to repair. */
export function diagnostics(output, folder) {
  const found = new Map();
  for (const line of output.split('\n')) {
    const match = DIAGNOSTIC.exec(line.replace(/\u001b\[[\d;]*m/gu, ''));
    if (!match) continue;
    const file = !match[1] ? `${folder}/tsconfig.json` : match[1].startsWith('/') ? match[1].replace(WORKER, '') : posix.join(folder, match[1]);
    // So that an error stays the same one on another worker. The compiler cuts a long text at a fixed length, the folder's
    // name included, so a path that it cut ends elsewhere there.
    const said = match[4].replace(WORKER, '').replace(/(?<=import\(")[^"']*(?=\.\.\.')/gu, '');
    const key = `${file} ${match[3]} ${said}`;
    found.set(key, { file, times: (found.get(key)?.times ?? 0) + 1, text: `${file}(${match[2] ?? 1}): ${match[3]}: ${said.slice(0, 300)}` });
  }
  const follows = key => / TS6305 .*has not been built from source file '([^']+)'/u.exec(key)?.[1];
  const wrong = new Set([...found].filter(([key]) => !follows(key)).map(([, { file }]) => file));
  for (const key of found.keys()) if (wrong.has(follows(key))) found.delete(key);
  return found;
}

const SOURCE = /\.[cm]?[jt]sx?$/u;
const ENGINE_TEST = /^apps\/cli\/src\/(?:testkit\/engines|agent\/runtime\/bridges\/executionRun)\//u;
const DATABASE_TEST = /^apps\/server\/.*\.dbcontract\./u;
const APP_RUN_TEST = /^apps\/ui\/sources\/(?:components\/(?:sessions|machines)\/runs|sync\/(?:runtime|domains)\/executionRuns)\//u;
const TEST = /\.(?:test|spec)\.[cm]?tsx?$/u;
// The browser journeys need Playwright, the slow ones a large place for up to half an hour each.
const ON_GITHUB = /^packages\/tests\/suites\/(?:ui-e2e\/|core-e2e\/.*\.slow\.e2e\.test\.ts$)/u;
const STACK_TEST = /^apps\/stack\/(?:scripts|tests)\/.*\.test\.mjs$/u;
const NODE_TEST = /^(?:apps\/stack\/(?:scripts|tests)\/|scripts\/).*\.test\.mjs$/u;
const TEXT = /\.(?:md|txt|css|svg|png|jpe?g|gif|webp|ico|woff2?|ttf|mp[34]|wav)$/u;
const FIRST = ['apps/cli', 'apps/server', 'packages/protocol', 'apps/ui'];

/** The packages whose types can differ after a change, `changed` missing means all. A source file reaches what imports it,
 *  file by file, and the packages that name its package. What is neither source nor text (settings, data, a package.json, a
 *  .d.ts file) may reach every package that reads anything of its own. A text changes no types: its own package is enough. */
export function packagesToCheck(packages, changed, importers = new Map()) {
  if (!changed || changed.some(path => /^(?:[^/]+\.(?:json|ya?ml)|patches\/.*|scripts\/workspaces\/.*)$/u.test(path))) return new Set(packages.map(({ folder }) => folder));
  const readers = new Map(packages.map(one => [one.folder, new Set(packages.filter(other => other.uses.includes(one.name)).map(({ folder }) => folder))]));
  for (const [file, others] of importers) for (const other of others) if (packageOf(other) !== packageOf(file)) readers.get(packageOf(file))?.add(packageOf(other));
  const found = new Set(changed.map(packageOf));
  const files = new Set(changed.filter(path => SOURCE.test(path) && !/\.d\.[cm]?ts$/u.test(path)));
  const whole = new Set(changed.filter(path => !files.has(path) && !TEXT.test(path)).map(packageOf));
  for (const file of files) {
    found.add(packageOf(file));
    for (const other of [...importers.get(file) ?? [], ...importers.get(packageOf(file)) ?? []]) files.add(other); // a Set visits what is added on the way
  }
  for (const one of packages) if ([...files].some(file => packageOf(file) === one.folder)) for (const other of packages) if (other.uses.includes(one.name)) whole.add(other.folder);
  for (const folder of whole) for (const other of readers.get(folder) ?? []) whole.add(other);
  return new Set(packages.map(({ folder }) => folder).filter(folder => found.has(folder) || whole.has(folder)));
}

let revision;
/** What the loops ask of a commit. They look every minute, and reading the imports of all files takes ten seconds and a
 *  gigabyte, so the last commit asked for is read once for all of them. */
function revisionOf(sha) {
  if (revision?.sha === sha) return revision;
  const files = lines(git('ls-tree', '-r', '--name-only', sha, 'apps', 'packages'));
  const sources = files.filter(path => SOURCE.test(path));
  let texts;
  const text = file => (texts ??= importLines(sha))(file);
  const packages = files.filter(path => /^(?:apps|packages|packages\/plugins)\/[^/]+\/package\.json$/u.test(path)).map(path => {
    const manifest = JSON.parse(git('show', `${sha}:${path}`));
    return { folder: posix.dirname(path), name: manifest.name, checked: Boolean(manifest.scripts?.typecheck), builds: Boolean(manifest.scripts?.build),
      uses: Object.keys({ ...manifest.dependencies, ...manifest.devDependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies }) };
  });
  const changes = new Map();
  let importers;
  const since = from => {
    if (!changes.has(from)) {
      const changed = from === sha ? [] : lines(git('diff', '--no-renames', '--name-only', from, sha));
      // Files that are gone stay in, so that what still imports them is found.
      importers ??= changed.some(path => !TEXT.test(path)) ? importersOf([...new Set([...sources, ...changed.filter(path => SOURCE.test(path) && /^(?:apps|packages)\//u.test(path))])], text) : undefined;
      changes.set(from, { own: new Set(changed.map(packageOf)), reached: packagesToCheck(packages, changed, importers) });
    }
    return changes.get(from);
  };
  return revision = { sha, packages, files: new Set(files), text, since };
}

const ASCII = 'not ASCII ';
const IMPORT = 'forbidden import ';
/** The setup package and the installer refuse code with a regular expression that is not ASCII, and that showed only when
 *  somebody built them. This asks their own check about the changed files that can get into them, and the check of the
 *  plugins' imports about changed plugin files: what it said before the change already is not named. */
async function sourceRules({ entry, sha, tell, text }) {
  const from = entry.ascii ?? sha;
  if (from === sha) { entry.ascii = sha; return; }
  const refused = Object.entries(entry.failures).filter(([key]) => key.startsWith(ASCII)).map(([, { file }]) => file);
  const files = [...new Set([...refused, ...lines(git('diff', '--no-renames', '--diff-filter=d', '--name-only', from, sha, '--', 'apps/cli/src', 'packages'))])]
    .filter(file => SOURCE.test(file) && !inTests({ file }) && !/\.d\.[cm]?ts$|^packages\/(?:tests|plugin-ui|plugins\/[^/]+\/src\/ui)\//u.test(file));
  const codes = files.map(file => [file, spawnSync('git', ['show', `${sha}:${file}`], { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 30 }).stdout]).filter(([, code]) => /[^\0-\x7f]/u.test(code));
  const failures = new Map();
  if (codes.length) {
    const checker = join(root, 'packages/cli-common/sourceRuntimeEntries.mjs');
    const { SOURCE_RUNTIME_OUTPUT_OPTIONS, describeNonAsciiCode } = await import(pathToFileURL(checker));
    const { transformSync } = createRequire(checker)('esbuild');
    for (const [file, source] of codes) {
      let made;
      try { made = transformSync(source, { ...SOURCE_RUNTIME_OUTPUT_OPTIONS, legalComments: 'none', loader: file.endsWith('x') ? 'tsx' : /ts$/u.test(file) ? 'ts' : 'js', sourcemap: 'external', logLevel: 'silent' }); }
      catch { continue; } // a syntax error: the type check names it
      const why = describeNonAsciiCode(Buffer.from(made.code));
      if (!why) continue;
      const before = made.code.slice(0, made.code.search(/[^\0-\x7f]/u)).split('\n');
      const { originalLine = 0 } = new SourceMap(JSON.parse(made.map)).findEntry(before.length - 1, before.at(-1).length);
      failures.set(`${ASCII}${file}`, { file, from, text: `${file}(${originalLine + 1}): a regular expression with a character that is not ASCII; the setup package and the installer refuse it, write it as \\u....: ${why}` });
    }
  }
  const known = Object.entries(entry.failures).filter(([key]) => key.startsWith(IMPORT));
  const plugins = [...new Set([...known.map(([, { file }]) => file), ...lines(git('diff', '--no-renames', '--diff-filter=d', '--name-only', from, sha, '--', 'packages/plugins'))])].filter(file => SOURCE.test(file) && !inTests({ file }));
  if (plugins.length) {
    const { validateExtensionImportBoundaries } = await import(pathToFileURL(join(root, 'scripts/testing/migrations/lib/extensionImportBoundaries.ts')));
    const read = commit => new Map(validateExtensionImportBoundaries({ rootDir: root, inventory: plugins.map(filePath => [filePath, spawnSync('git', ['show', `${commit}:${filePath}`], { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 30 })])
      .filter(([, { status }]) => status === 0).map(([filePath, { stdout }]) => ({ filePath, content: stdout })) })
      .violations.map(({ filePath, specifier, kind, details }) => [`${IMPORT}${filePath} ${kind} ${specifier}`, { file: filePath, from, text: `${filePath}: ${kind} ${specifier}: ${details}` }]));
    const before = read(from);
    for (const [key, failure] of read(sha)) if (entry.failures[key] || !before.has(key)) failures.set(key, failure);
  }
  const events = compare(entry, { failures, keep: (failure, key) => !key.startsWith(ASCII) && !key.startsWith(IMPORT) }, sha, 'types', text);
  entry.ascii = sha;
  tellLanes([...failures.keys()].map(key => entry.failures[key]).filter(({ since }) => since === sha));
  tell({ events });
}

/** The commit a loop of the types reads next. Once every loop of BUILT is through with the common one, `whole` says how it is. */
export function nextCommit(entry, large, newest, source) {
  if (!BUILT.includes(large)) return newest;
  const loop = large ?? 'small';
  const { round } = entry;
  if (round && !(loop in round.red)) {
    const own = Object.entries(entry.packages ?? {}).filter(([folder]) => large ? folder === large : folder.startsWith('packages/') && !LARGE.includes(folder));
    const tried = own.filter(([, one]) => one.sha === round.sha || one.tried === round.sha);
    if (own.length && tried.length === own.length) round.red[loop] = own.flatMap(([folder, one]) => {
      const errors = Object.values(entry.failures).filter(failure => failure.folder === folder && !inTests(failure) && !borrowed(entry, failure)).length;
      return one.sha !== round.sha ? [`${folder} not read`] : errors ? [`${folder} ${errors}`] : [];
    });
  }
  if (round && Object.keys(round.red).length < BUILT.length) return loop in round.red ? newest : round.sha;
  if (round) {
    entry.whole = { ...round, red: Object.values(round.red).flat() };
    if (!entry.whole.red.length) entry.clean = entry.whole;
  }
  entry.round = { sha: newest, source, red: {} };
  return newest;
}

/** Reads the types of one large package (`large`) in a run on whichever worker has room, or of all others in one run. The launcher brings the packages and the database clients. */
export async function types({ entry, sha, tell, large }) {
  const { source } = entry; // another loop may set it meanwhile
  const { packages, text, since } = revisionOf(sha);
  delete entry.notRun;
  const known = entry.packages ?? {};
  entry.packages = Object.fromEntries(packages.filter(({ checked }) => checked).map(({ folder }) => [folder, { ...known[folder] }]));
  entry.failures = Object.fromEntries(Object.entries(entry.failures).filter(([, { folder }]) => !folder || entry.packages[folder]));
  entry.sha = sha;
  await sourceRules({ entry, sha, tell, text });
  // Each package was read at its own revision. What no change since then can reach is as good as read at this one.
  let due = [];
  // Of those never read, the ones somebody works on come first.
  const recent = new Set(Object.values(entry.packages).every(one => one.sha) ? [] : lines(git('log', '--since=2 days ago', '--format=', '--name-only', sha, '--', 'apps', 'packages')).map(packageOf));
  for (const [folder, one] of Object.entries(entry.packages).filter(([folder]) => large ? folder === large : !LARGE.includes(folder))) {
    if (one.sha && !since(one.sha).reached.has(folder)) one.sha = sha;
    else if (one.tried !== sha) due.push({ folder, changed: one.sha ? since(one.sha).own.has(folder) : recent.has(folder) });
  }
  if (!due.length) return;
  // What may end the run again comes last, and first those with a change of their own, then those never read, then those read longest ago.
  const last = folder => entry.packages[folder];
  due = due.sort((a, b) => Boolean(last(a.folder).reason) - Boolean(last(b.folder).reason) || b.changed - a.changed || Boolean(last(a.folder).sha) - Boolean(last(b.folder).sha) || (last(a.folder).began ?? 0) - (last(b.folder).began ?? 0)).map(({ folder }) => folder);
  const finish = (folder, started, run) => {
    const found = diagnostics(run.output, folder);
    // The compiler runner says itself when a project did not get to its end. A failure without any message never got to the compiler.
    const unbuilt = /^\[typecheck-declaration-failure\].*$/mu.exec(run.output)?.[0] ?? /^\[hstack-exec\] (the database clients could not be generated)$/mu.exec(run.output)?.[1];
    const broken = unbuilt ?? /^\[typecheck-reference-cycle\].*$/mu.exec(run.output)?.[0] ?? /^\[typecheck-failure\] (?!.*reason=compiler-exit).*$/mu.exec(run.output)?.[0];
    const complete = run.code === 0 || (found.size > 0 && !broken && ![75, 124, 137].includes(run.code));
    const from = entry.packages[folder].sha ?? null;
    for (const failure of found.values()) Object.assign(failure, { folder, from });
    const seconds = Math.round((Date.now() - started) / 1000);
    if (!complete) {
      // What it saw until then is no result: the reading before stays as it was. Without the packages it reads, a check even
      // reports the gap a thousand times.
      const seen = found.size && !unbuilt ? `, ${found.size} errors seen until then` : '';
      Object.assign(entry.packages[folder], { began: started, tried: sha,
        reason: `tried ${sha.slice(0, 11)}, interrupted after ${seconds} s${run.worker ? ` on ${run.worker}` : ''}${seen}: ${(run.code !== 124 && broken) || run.reason}` });
      tell({ now: [] });
      return;
    }
    const before = perLane(entry, folder);
    const events = compare(entry, { failures: found, keep: failure => failure.folder !== folder }, sha, 'types', text);
    if (from) tellLanes(Object.values(entry.failures).filter(failure => failure.folder === folder && failure.since === sha && failure.known && !inTests(failure) && !borrowed(entry, failure)));
    const change = from ? { before, fresh: perLane(entry, folder, failure => failure.known && failure.since === sha) } : undefined;
    entry.packages[folder] = { began: started, read: Date.now(), change, tried: sha, sha, worker: run.worker, seconds, waited: run.waited, prepared: run.prepared,
      projects: [...run.output.matchAll(new RegExp(COMPILED, 'gmu'))]
        .map(([, project, size, time]) => `${basename(project).replace(/^source-tsconfig\.|\.?json$/gu, '') || 'one project'} ${(size / 2 ** 20).toFixed(1)} GB ${Math.round(time / 1000)} s`) };
    const own = Object.values(entry.failures).filter(failure => packageOf(failure.file) === folder && !borrowed(entry, failure));
    const tests = own.filter(inTests).length;
    tell({ events, now: [], notes: APPS.includes(folder) ? { [folder]: `${own.length - tests} different errors in product code, ${tests} in tests at ${sha.slice(0, 11)}${source ? ` (v0.3 up to ${source})` : ''}. List: LANDED-types.txt beside this file, the lines that start with ${folder}/` } : {} });
  };
  const started = Date.now();
  if (large) {
    tell({ now: due });
    // The launcher gives the apps a large place itself. The SDK first has packages built, two at a time.
    return finish(large, started, await launch(sha, large, 'pnpm --silent run typecheck', { minutes: 0, options: large === 'packages/sdk' ? `--large ${MEASURED}` : MEASURED }));
  }
  const starts = [];
  const { begun, peak, worker, reason } = await launchAll(sha, `--types ${due.join(' ')}`, { options: MEASURED,
    onStart: i => { starts[i] = Date.now(); tell({ now: [due[i]] }); }, onEnd: (i, run) => finish(due[i], starts[i], run) });
  if (!begun) throw new Error(`the small packages: ${reason}`);
  entry.notes = [`${begun} of ${due.length} small packages in one run at ${sha.slice(0, 11)} on ${worker}, ${Math.round((Date.now() - started) / 1000)} s with waiting, at most ${(peak / 2 ** 30).toFixed(1)} GB of memory`];
  tell({});
}

const BUILD = 'build ';
const READERS = 12; // Two build at a time, each for about two minutes, after eight for the packages that all of them use.
/** Builds the packages a change reaches with GitHub's own command, in one run beside the readings of the types: some errors
 *  only show in the declarations a build writes. The command goes on past a package that fails and says of each how it ended.
 *  Nothing is said of a package that needs one that failed. Packages with a change of their own come first; of those that only
 *  use a changed one, some in each round: on 29 December 2026 all 148 at once were not through after 39 minutes. */
export async function builds({ entry, sha, tell }) {
  const { packages, files, text, since } = revisionOf(sha);
  const folders = new Map(packages.filter(({ folder, builds }) => builds && folder.startsWith('packages/')).map(({ folder, name }) => [name, folder]));
  const known = entry.builds ?? {};
  entry.builds = Object.fromEntries([...folders.values()].map(folder => [folder, { ...known[folder] }]));
  const of = key => key.startsWith(BUILD) ? key.split(' ')[1] : undefined;
  entry.failures = Object.fromEntries(Object.entries(entry.failures).filter(([key]) => !of(key) || entry.builds[of(key)]));
  const due = [...folders].filter(([, folder]) => {
    const one = entry.builds[folder];
    if (one.sha && !since(one.sha).reached.has(folder)) one.sha = sha;
    return one.sha !== sha && one.tried !== sha;
  });
  if (!due.length) return;
  const last = ([, folder]) => entry.builds[folder].sha ?? entry.builds[folder].tried;
  const { own = [], readers = [] } = Object.groupBy(due, one => last(one) && since(last(one)).own.has(one[1]) ? 'own' : 'readers');
  readers.sort(([, a], [, b]) => (entry.builds[a].at ?? 0) - (entry.builds[b].at ?? 0));
  const now = [...own, ...readers.slice(0, READERS)];
  const run = await launch(sha, '.', `node scripts/workspaces/ensureWorkspacePackagesBuiltCli.mjs --skip-plugin-publication ${now.map(([name]) => name).join(' ')}`,
    { minutes: LONGEST, options: '--large --queue-first --env=CI=true --env=HAPPIER_WORKSPACE_BUILD_MODE=source-dev' });
  const said = run.output.split('\n');
  const ends = said.flatMap((line, at) => {
    const [, name, how] = /^\[workspace-build\] (\S+): (\S+);/u.exec(line) ?? [];
    // One is built although a declaration of it could not be written: that is told like a failure, and those that need it are built.
    return folders.has(name) ? [{ at, folder: folders.get(name), failed: ['failed', 'undeclared'].includes(how) }] : [];
  });
  // What was killed says nothing about the code.
  const killed = [75, 124, 137].includes(run.code) || /sig(?:nal)?[= ]SIG|ENOSPC|out of memory/iu.test(run.output);
  const [failures, ended] = [new Map(), new Set(ends.filter(({ failed }) => !failed).map(({ folder }) => folder))];
  const from = folder => entry.builds[folder].sha ?? null;
  for (const [at, line] of said.entries()) {
    // Several packages build at once, so a message belongs to the next one that failed and has this file.
    for (const { folder } of ends.filter(one => one.failed && one.at > at)) {
      const [found] = diagnostics(line, folder);
      if (!found) break;
      if (!files.has(found[1].file)) continue;
      failures.set(`${BUILD}${folder} ${found[0]}`, { ...found[1], from: from(folder) });
      ended.add(folder);
      break;
    }
  }
  const told = (start, at) => tail(said.slice(start, at).join('\n'));
  for (const [i, { at, folder }] of ends.entries()) if (!ended.has(folder) && !killed) {
    failures.set(`${BUILD}${folder}`, { file: `${folder}/`, from: from(folder), text: `${folder}/: it does not build: ${told((ends[i - 1]?.at ?? -1) + 1, at) || told(0, at)}` });
    ended.add(folder);
  }
  const events = compare(entry, { failures, keep: (failure, key) => !ended.has(of(key)) }, sha, 'types', text);
  for (const [, folder] of now) Object.assign(entry.builds[folder], { tried: sha, at: Date.now() });
  for (const folder of ended) entry.builds[folder].sha = sha;
  const missing = now.filter(([, folder]) => !ended.has(folder)).map(([, folder]) => folder);
  const later = due.length - now.length;
  entry.unbuilt = [
    missing.length && `the build of ${missing.length} packages, ${ended.size && !killed ? 'they need one that failed' : run.reason}: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', ...' : ''}`,
    later && `the build of ${later} more packages that use a changed one: they come in the next rounds`,
  ].filter(Boolean).join('; ') || undefined;
  tellLanes([...failures.keys()].map(key => entry.failures[key]).filter(failure => failure.since === sha && failure.known));
  tell({ events });
}

/** Who imports a file, over all source files. Reading them takes about ten seconds, once in a step. */
export function importersOf(files, read) {
  const stem = file => file.replace(/(?:\.(?:web|native|ios|android))?\.[cm]?[jt]sx?$/u, '');
  const byStem = Map.groupBy(files, stem);
  const importers = new Map();
  for (const file of files) {
    for (const start of importsOf(file, read(file))) {
      for (const target of byStem.get(start) ?? byStem.get(`${start}/index`) ?? (/^apps\/[^/]+$/u.test(start) ? [start] : [])) importers.set(target, [...importers.get(target) ?? [], file]);
    }
  }
  return importers;
}

/** The lines with imports of all files of a revision, without a checkout. */
function importLines(sha) {
  const texts = new Map();
  for (const line of lines(git('grep', '-IE', `(from|import|require|mock)\\(? *(['"]|$)|^ *['"]`, sha, '--', 'apps', 'packages', 'scripts'))) {
    const [, file, text] = /^[^:]+:([^:]+):(.*)$/u.exec(line) ?? [];
    if (SOURCE.test(file)) texts.set(file, `${texts.get(file) ?? ''}${text}\n`);
  }
  // A part of a text keeps the whole one in memory, here 270 MB for every commit a loop still holds.
  for (const [file, text] of texts) texts.set(file, Buffer.from(text).toString());
  return file => texts.get(file) ?? '';
}

// Vitest writes its report to a file, and the launcher deletes the folder: the run prints it at its end.
const RUN_TESTS = 'rm -f "$TMPDIR/report"; VITE_CONFIG_NATIVE_IGNORE_WARNING=true pnpm exec vitest run --reporter=default --reporter=json --outputFile.json="$TMPDIR/report" "$@"; code=$?; cat "$TMPDIR/report"; exit $code';
/** Native Node reporter. Adapt completed files to the same report the follower reads for Vitest. */
export default async function* nodeReport(events) {
  const cases = new Map();
  const testResults = [];
  for await (const { type, data } of events) {
    if (type === 'test:stderr') { yield data.message; continue; }
    if (type === 'test:summary') {
      if (!data.file) {
        yield JSON.stringify({ numTotalTestSuites: testResults.length, testResults, numFailedTests: data.counts.failed }) + '\n';
      } else if (!data.counts.cancelled) {
        const assertionResults = cases.get(data.file) ?? [];
        testResults.push({ name: data.file, status: data.success ? 'passed' : 'failed', assertionResults });
        if (data.success && assertionResults.length && assertionResults.every(({ status }) => status === 'passed')) yield ` ✓ ${data.file} (${assertionResults.length} tests) \n`; // as Vitest does
      }
      continue;
    }
    if (!data.entryFile || !['test:pass', 'test:fail'].includes(type)) continue;
    const error = data.details.error;
    if (error?.failureType === 'subtestsFailed' || data.details.type === 'suite' && !error) continue;
    const assertion = {
      fullName: [data.classname, data.name].filter(Boolean).join(' '),
      status: data.skip || data.todo ? 'skipped' : error ? 'failed' : 'passed',
      failureMessages: error ? [String(error.cause ?? error)] : [],
    };
    if (!cases.has(data.entryFile)) cases.set(data.entryFile, []);
    cases.get(data.entryFile).push(assertion);
  }
}
// The contracts with the database need one: this command starts it in Docker and fills it.
const RUN_DATABASE_TESTS = 'node packages/tests/scripts/run-extended-db-docker.mjs --db postgres --mode contract --contract-report "$TMPDIR/report" "$@"; code=$?; cat "$TMPDIR/report"; exit $code';
/** Runs a command at a revision on whichever worker has room. Waiting for one has no limit, the run itself has. The types of
 *  an app have none (0): the slowest worker needs far longer than the others, and a reading that was cut off is worth nothing. */
async function launch(sha, folder, command, { minutes = 15, options = '' } = {}) {
  const [asked, said] = [Date.now(), []];
  let [placed, checking] = [];
  const { code } = await sh(`apps/stack/bin/hstack-exec --base=${sha} --cwd=${folder} ${options} -- ${minutes ? `timeout -k 10 ${minutes}m ` : ''}${command}`, { minutes: 1440, onLine: line => {
    said.push(line);
    if (runningOn(line)) placed = Date.now();
    const first = COMPILED.exec(line);
    if (first) checking ??= Date.now() - first[3];
  } });
  const output = said.join('\n');
  const seconds = (from, to) => from && to && Math.max(0, Math.round((to - from) / 1000));
  return { ...result({ code, output }, minutes, runningOn(output)), waited: seconds(asked, placed), prepared: seconds(placed, checking) };
}
/** What the compiler runner says after each project: its name, its memory, its time. */
const COMPILED = /^\[typescript\] \{"project":"([^"]+)".*"maxRssKiB":(\d+).*"elapsedMs":(\d+)/mu;
const runningOn = output => /^\[hstack-exec\] running on (\S+)/mu.exec(output)?.[1];
function result({ code, output }, minutes, worker) {
  const [reports, said] = [[], []];
  for (const line of lines(output)) {
    if (!/^\{"(?:numTotalTestSuites|graph)"/u.test(line)) said.push(line);
    else try { reports.push(JSON.parse(line)); } catch { said.push('its report is cut in half'); }
  }
  const last = tail(said.join('\n'));
  const reason = code === 124 ? `stopped after ${minutes} minutes${last && `; it said last: ${last}`}` : last || `exit ${code}`;
  return { code, output, worker, reports, reason: worker ? `${reason}, on ${worker}` : reason };
}

/** Runs several commands one after the other in one run (`each` there), so that they ask for one place and share the packages
 *  built for them. Each result comes as soon as it is there. When the run ends early, the command it was at gets the reason,
 *  and those behind it are not begun. */
async function launchAll(sha, args, { options = '', onStart, onEnd }) {
  const said = [];
  let [begun, open, peak] = [0, false, 0];
  const run = await sh(`apps/stack/bin/hstack-exec --base=${sha} --cwd=. ${options} -- timeout -k 10 ${LONGEST}m node scripts/landed/check.mjs ${args} 2>&1`, { minutes: 1440, onLine: line => {
    let message = {};
    if (/^\{"(?:start|end)":/u.test(line)) try { message = JSON.parse(line); } catch { return; } // cut off with the connection
    else said.push(line);
    if ('start' in message) { [begun, open] = [message.start + 1, true]; onStart(message.start); }
    if (!('end' in message)) return;
    [open, peak] = [false, message.peak];
    onEnd(message.end, result({ code: message.code, output: [...said, message.output].join('\n') }, message.minutes, runningOn(said.join('\n'))));
  } });
  const ended = result({ code: run.code || 1, output: said.join('\n') }, LONGEST, runningOn(said.join('\n')));
  if (open) onEnd(begun - 1, ended);
  return { ...ended, begun, peak };
}

/** The other end of launchAll. */
async function each(items, minutes) {
  // How much memory the whole run used, and how often something in it was killed for memory. Only Linux says so.
  const group = name => { try { return readFileSync(`/sys/fs/cgroup${/^0::(.*)$/mu.exec(readFileSync('/proc/self/cgroup', 'utf8'))[1]}/${name}`, 'utf8'); } catch { return ''; } };
  const killed = () => Number(/^oom_kill (\d+)$/mu.exec(group('memory.events'))?.[1] ?? 0);
  for (const [i, [folder, command]] of items.entries()) {
    console.log(JSON.stringify({ start: i }));
    const before = killed();
    const { code, output } = await sh(command, { cwd: join(root, folder), minutes });
    const memory = killed() > before;
    console.log(JSON.stringify({ end: i, code: memory ? 137 : code, minutes, peak: Number(group('memory.peak')), output: memory ? `${output}\nOUT OF MEMORY: the system killed a part of it` : output }));
  }
}

const ENTRY_LOADS = 'apps/stack/scripts/perf/entry-load.mjs';
/** Whether every start file still loads. What made one fail is looked for since it last loaded. */
function startsLoad({ entry, sha, tell, read }, { code, reports, reason }) {
  const failures = new Map();
  const loaded = entry.loaded ??= {};
  const seen = new Set(reports.map(({ graph }) => `start file ${graph}`));
  for (const { graph, entry: start, status, firstFailingModule, loadError } of reports) {
    if (status !== 'failed') { loaded[graph] = sha; continue; }
    const file = (firstFailingModule ?? start).replace(/^.*?\/(?=(?:apps|packages|scripts)\/)/u, '');
    failures.set(`start file ${graph}`, { file, from: loaded[graph] ?? null, text: `${start} does not load: ${file}: ${lines(loadError?.message ?? '')[0]?.slice(0, 300) ?? ''}` });
  }
  const whole = code === 0 || code === 1 && failures.size > 0 && !/Entry loads incomplete/u.test(reason);
  entry.starts = whole ? undefined : `whether every start file loads: ${reason}`;
  entry.startsSeen = sha;
  if (whole && !failures.size) entry.startsLoaded = { sha, at: Date.now(), count: reports.length };
  tell({ events: compare(entry, { failures, keep: (_, key) => !seen.has(key) }, sha, 'tests', read), now: [] });
}

/** Runs edited test files, the last landed first, then red and interrupted ones again. What a round has no room for waits in
 *  `entry.open`, so a restart loses only what was running. `only` takes the tests of one of the KINDS, `busy` holds
 *  what the other loops run now. */
export async function tests({ entry, sha, tell, only, busy = new Set() }) {
  if (!entry.sha) {
    Object.assign(entry, { sha, notRun: ['tests: not run yet, they start with the next change'] });
    return tell();
  }
  const listed = revision => new Set(lines(git('ls-tree', '-r', '--name-only', revision, 'apps', 'packages', 'scripts')).filter(path => SOURCE.test(path)));
  const known = listed(sha);
  const read = file => revisionOf(sha).text(file);
  const isTest = file => !ON_GITHUB.test(file) && (TEST.test(file) || NODE_TEST.test(file));
  entry.open ??= {};
  entry.ran ??= {};
  entry.notRun ??= [];
  const taken = new Map();
  // One that landed again while it ran keeps its turn.
  const same = file => !taken.has(file) || entry.open[file]?.since === taken.get(file);
  const leave = (group, reason, next) => { for (const file of group) if (same(file)) entry.open[file] = { ...entry.open[file], reason, next, tried: Date.now() }; };
  const noMemory = run => run.code === 137 && run.output.includes('OUT OF MEMORY');
  const waits = file => ['round', 'revision'].includes(entry.open[file]?.next);
  // Tests of the engines and of the database find faults in code far from them. They run again when code beside them changed,
  // and all of them once a night (UTC).
  const repeat = chosen => { for (const file of known) if ((ENGINE_TEST.test(file) || DATABASE_TEST.test(file)) && isTest(file) && !waits(file) && entry.open[file]?.next !== 'change' && chosen(file)) entry.open[file] = { from: entry.ran[file] ?? null, reason: AGAIN, next: 'round', tried: Date.now() }; };
  const moved = entry.sha !== sha;
  if (moved) {
    entry.notRun = entry.notRun.filter(line => !line.startsWith('tests: '));
    const landed = new Map();
    let at = 0;
    for (const line of lines(git('log', '--no-merges', '--no-renames', '--name-only', '--format=%x02%ct', `${entry.sha}..${sha}`))) if (line[0] === '\x02') at = line.slice(1) * 1000; else if (!landed.has(line)) landed.set(line, at);
    const changed = [...landed.keys()].filter(file => isTest(file) && known.has(file));
    const before = changed.length ? listed(entry.sha) : undefined;
    // A failure is somebody's only when the same file ran before, or did not exist.
    for (const [i, file] of changed.entries()) entry.open[file] = { from: waits(file) ? entry.open[file].from : entry.ran[file] ?? (before.has(file) ? null : entry.sha), reason: WAITS, next: 'round', since: landed.get(file) - i };
    const folders = new Set([...landed.keys()].filter(file => SOURCE.test(file) && !isTest(file)).map(file => posix.dirname(file)));
    repeat(file => folders.has(posix.dirname(file)));
    if (!changed.length) entry.notRun.push('tests: no edited test files at this commit');
    entry.sha = entry.at = sha;
  }
  const today = new Date().toISOString().slice(0, 10);
  if ((entry.night ??= today) !== today) { entry.night = today; repeat(() => true); }
  for (const list of [entry.open, entry.ran]) for (const file of Object.keys(list)) if (!known.has(file) || !isTest(file)) delete list[file];
  const removed = compare(entry, { failures: new Map(), keep: (failure, key) => key.startsWith('start file ') || known.has(failure.file) && isTest(failure.file) }, sha, 'tests', read);
  if (moved || removed.length) tell({ events: removed });
  const integrationNode = file => NODE_TEST.test(file) && isIntegrationTestFile(file);
  const waiting = Object.keys(entry.open).filter(waits);
  leave(waiting.filter(integrationNode), STACK_ONLY, 'change');
  const failed = Object.entries(entry.failures).flatMap(([key, { file }]) => !key.startsWith('start file ') && isTest(file) ? [file] : []);
  const ran = new Set();
  // The usual setup leaves integration tests out. A package names the setups for them, one after the other, in its own script.
  const named = new Map();
  const setupsOf = folder => {
    if (!named.has(folder)) named.set(folder, known.has(`${folder}/vitest.config.ts`) ? integrationSetups(git('show', `${sha}:${folder}/package.json`)) : []);
    return named.get(folder);
  };
  const testPackage = 'packages/tests';
  const testManifest = `${testPackage}/package.json`;
  const testScripts = git('ls-tree', sha, '--', testManifest)
    ? JSON.parse(git('show', `${sha}:${testManifest}`)).scripts : {};
  const configuredSuites = [
    [/^(?:suites\/(?:core-e2e|core-layer|contracts|runtime-unification)|src\/testkit)\//u, 'core:fast', 'core'],
    [/^suites\/agents\//u, 'agents', 'agents'],
    [/^suites\/stress\//u, 'stress', 'stress'],
  ].map(([files, script, kind]) => ({ files, kind, setups: testScriptSetups(testScripts?.[`test:${script}`]) }));
  const kindOf = file => {
    if (NODE_TEST.test(file)) return 'node';
    if (DATABASE_TEST.test(file)) return 'database';
    const folder = packageOf(file);
    if (file.includes('.integration.') && setupsOf(folder).length) return 'integration';
    if (folder === testPackage) {
      const suite = configuredSuites.find(({ files, setups }) => setups.length && files.test(posix.relative(folder, file)));
      if (suite) return suite.kind;
    }
    return 'usual';
  };
  const large = file => Boolean(entry.open[file]?.large);
  const atOnce = file => entry.open[file]?.atOnce ?? TESTS_AT_ONCE;
  const loopOf = file => large(file) ? 'large' : ['usual', 'node'].includes(kindOf(file)) ? 'ordinary' : kindOf(file);
  const mine = [...new Set([...waiting, ...failed])].filter(file => !busy.has(file) && !integrationNode(file) && (!only || only === loopOf(file)));
  // One that failed has no open entry: its failure says when it last ran, or it would come before all that wait.
  const redAt = new Map(Object.values(entry.failures).map(({ file, ranAt }) => [file, ranAt]));
  const lastTry = file => entry.open[file]?.tried ?? redAt.get(file) ?? 0;
  const [never, again] = [mine.filter(file => entry.open[file]?.since && !entry.open[file].tried), mine.filter(file => !entry.open[file]?.since || entry.open[file].tried)];
  const [fresh, repeated] = KINDS[only ?? 'ordinary'];
  // Changed tests of Runs and engines first: most of what people do goes through them.
  const first = file => Number(ENGINE_TEST.test(file) || APP_RUN_TEST.test(file));
  const newest = never.sort((a, b) => first(b) - first(a) || entry.open[b].since - entry.open[a].since).splice(0, Math.floor(fresh * 3 / 4));
  const chosen = [...newest, ...never.slice(newest.length - fresh), ...again.sort((a, b) => lastTry(a) - lastTry(b)).slice(0, repeated)];
  for (const file of chosen) taken.set(file, entry.open[file]?.since);
  const folderOf = file => NODE_TEST.test(file) && !STACK_TEST.test(file) ? '.' : packageOf(file);
  const groups = [...Map.groupBy(chosen, file => `${folderOf(file)} ${kindOf(file)} ${large(file)} ${atOnce(file)}`).values()].flatMap(all => {
    const folder = folderOf(all[0]);
    const kind = kindOf(all[0]);
    const setups = kind === 'integration' ? setupsOf(folder) : configuredSuites.find(suite => suite.kind === kind)?.setups ?? [known.has(`${folder}/vitest.config.ts`) ? 'vitest.config.ts' : posix.relative(folder, 'vitest.config.ts')];
    const quickly = loopOf(all[0]) === 'ordinary';
    const size = quickly ? atOnce(all[0]) : kind === 'database' ? all.length : INTEGRATION_AT_ONCE;
    return Array.from({ length: Math.ceil(all.length / size) }, (_, i) => ({ folder, kind, quickly, large: large(all[0]), setups, setup: 0, group: all.slice(i * size, (i + 1) * size) }));
  });
  const command = ({ folder, group, setups, setup, kind }) => {
    const files = group.map(file => quote(posix.relative(folder, file))).join(' ');
    if (kind !== 'node') return `sh -c ${quote(RUN_TESTS)} sh --config ${setups[setup]} --maxWorkers=2 --passWithNoTests ${files}`;
    const node = `node --conditions=happier-source --import ./${posix.relative(folder, 'packages/cli-common/registerSourceRuntime.mjs')}`;
    return folder === 'apps/stack'
      ? `sh -c ${quote(`NODE_OPTIONS="$NODE_OPTIONS --test-reporter=\\"$PWD/../../scripts/landed/check.mjs\\"" exec ${node} scripts/test_ci.mjs "$@"`)} sh ${files}`
      // Release programs load this package as it is built; GitHub builds it before these tests too.
      : `sh -c ${quote(`${group.some(file => /^scripts\/(pipeline|release)\//u.test(file)) ? 'node scripts/workspaces/ensureWorkspacePackagesBuiltCli.mjs @happier-dev/release-runtime >/dev/null 2>&1; ' : ''}exec ${node} --test --test-concurrency=2 --test-reporter=./scripts/landed/check.mjs "$@"`)} sh ${files}`;
  };
  const finish = (one, run) => {
    let { group } = one;
    const { folder, setups, setup, kind } = one;
    const { code, output, reports, reason } = run;
    const leftOut = [];
    const seen = new Set();
    const skipped = new Set();
    const failures = new Map();
    if (!reports.length) {
      // The report comes at the end, but each file has its line: `✓ file (3 tests) 5ms`, with more in the brackets when a case failed or was skipped.
      const plain = output.replace(/\u001b\[[\d;]*m/gu, '');
      const passed = new Set([...plain.matchAll(/^ *✓ (?:\|[^|]*\| )?(\S+) \(\d+ tests?\) /gmu)].map(([, file]) => file));
      const passes = file => passed.has(posix.relative(folder, file)) || passed.values().some(path => path.endsWith(`/${file}`));
      for (const file of group) if (passes(file)) { seen.add(file); if (same(file)) delete entry.open[file]; }
      group = group.filter(file => !passes(file));
      const ended = Map.groupBy(group, file => plain.includes(` ${posix.relative(folder, file)} `));
      leave(ended.get(false) ?? [], reason, 'round');
      leave(ended.get(true) ?? [], `finished, but their run did not: ${reason}`, 'round');
    }
    else {
      const suites = reports.flatMap(({ testResults }) => testResults); // the Stack's command runs two batches
      const strays = strayErrors(output);
      const belongsTo = (stray, file) => `/${stray.file}`.endsWith(`/${posix.relative(folder, file)}`);
      const unassigned = strays.filter(stray => !group.some(file => belongsTo(stray, file)));
      entry.notRun = entry.notRun.filter(line => !line.startsWith(`tests of ${folder}: `));
      if (unassigned.length) entry.notRun.push(`tests of ${folder}: ${unassigned.map(({ text }) => cause(text)).join(' | ')}`);
      const healthy = code === 0 || kind === 'node' && code === 1 && reports.some(({ numFailedTests }) => numFailedTests > 0) || suites.some(suite => suite.status === 'failed') || suites.length > 0 && strays.length > 0;
      // What failed did fail. Nothing else is known, not even that an earlier failure is gone.
      const lost = code === 137 ? `a part of the run was killed: ${reason}` : code === 124 ? reason : healthy ? '' : !suites.length && strays.length ? `no test ran: ${strays.map(({ text }) => cause(text)).join(' | ')}` : `no test failed, but the run did: ${reason}`;
      // Vitest shortens the message in its report, not in what it prints: a block for each error, headed by the cases that had it.
      const blocks = output.replace(/\u001b\[[\d;]*m/gu, '').split(/^⎯+\[\d+\/\d+\]⎯$/mu);
      const heads = (block, title) => lines(block).some(line => / FAIL {2}(?:\|[^|]*\| )?(.*)$/u.exec(line)?.[1].replaceAll(' > ', ' ') === title);
      const said = (file, { fullName, failureMessages = [] }) => [...failureMessages, ...blocks.filter(block => heads(block, `${posix.relative(folder, file)} ${fullName}`))].join('\n');
      for (const file of group) {
        const suite = suites.find(({ name }) => name.endsWith(`/${file}`));
        const cases = suite?.assertionResults ?? [];
        const lacking = cases.filter(one => one.status === 'failed' && UNBUILT.test(said(file, one)));
        for (const one of lacking) one.status = 'unbuilt';
        const red = cases.filter(({ status }) => status === 'failed');
        if (lacking.length && !red.length) suite.status = 'passed';
        // What failed before the database server ended did fail, like what failed before a run was lost.
        const end = kind === 'database' ? red.findIndex(one => NO_DATABASE.test(said(file, one))) : -1;
        const ended = end >= 0 || kind === 'database' && NO_DATABASE.test(suite?.message);
        if (end >= 0) red.splice(end);
        const unknown = ended ? 'the database server ended under it' : lost;
        if (unknown) leave([file], unknown, 'round');
        if (unknown && !red.length) continue;
        if (!suite) { leftOut.push(file); continue; }
        for (const { status, fullName } of suite.assertionResults) if (!['passed', 'failed'].includes(status)) skipped.add(`${file} ${fullName}`);
        if (suite.status !== 'failed' && !suite.assertionResults.some(({ status }) => status === 'unbuilt') && noneRan(suite.assertionResults.map(({ status }) => status))) { leave([file], SKIPPED, 'change'); continue; }
        const outside = ended ? [] : [...suite.message ? [suite.message] : [], ...strays.filter(stray => belongsTo(stray, file)).map(({ text }) => text)];
        if (outside.length && !red.length && outside.every(text => UNBUILT.test(text))) { leave([file], LACKING, 'change'); continue; }
        const from = entry.ran[file] ?? entry.open[file]?.from ?? null;
        if (!unknown) {
          seen.add(file);
          if (suite.assertionResults.every(({ status }) => ['passed', 'failed'].includes(status))) { if (same(file)) delete entry.open[file]; }
          else leave([file], IN_PART, 'part');
        }
        if (outside.length || !red.length && suite.status === 'failed') red.push({ fullName: suite.assertionResults.length ? 'outside its tests' : 'does not load', failureMessages: [outside.map(cause).join(' | ')] });
        for (const { fullName, failureMessages } of red) {
          failures.set(`${file} ${fullName}`, { file, from, text: `${file}: ${fullName}: ${cause(failureMessages?.[0] ?? '')}` });
        }
      }
    }
    // One file takes the memory or the time of all its run. So what such a run left comes again in smaller ones, and only a file
    // that lacks memory alone gets a large run, in the other loop: on 1 January 2027 76 of the 207 there had only lacked time.
    if (one.quickly && (noMemory(run) || code === 124)) for (const file of group) if (entry.open[file]?.next === 'round') {
      if (one.group.length === 1 && code !== 124) entry.open[file].large = true;
      else entry.open[file].atOnce = one.group.length > INTEGRATION_AT_ONCE ? INTEGRATION_AT_ONCE : 1;
    }
    const next = leftOut.length && setups[setup + 1] && { ...one, setup: setup + 1, group: leftOut };
    if (kind === 'node') leave(leftOut, `Node did not finish these files: ${cause(reason)}`, 'round');
    else leave(leftOut, LEFT_OUT, 'change');
    const events = compare(entry, { failures, keep: ({ file }, key) => !seen.has(file) || skipped.has(key) || key.startsWith('start file ') }, sha, 'tests', read);
    for (const file of seen) { ran.add(file); entry.ran[file] = sha; }
    for (const failure of Object.values(entry.failures)) if (seen.has(failure.file)) failure.ranAt = Date.now();
    tell({ events, now: [] });
    return next;
  };
  // Ordinary tests share these runs, behind the question whether the start files load, and wait like everybody. Each other group
  // has its own place in the same line. Only scheduled repeats let the others go first.
  const together = groups.filter(({ quickly }) => quickly).map(one => [one.folder, command(one), run => finish(one, run), one.group]);
  if ((only ?? 'ordinary') === 'ordinary' && entry.startsSeen !== sha && !busy.has(ENTRY_LOADS) && known.has(ENTRY_LOADS)) {
    chosen.push(ENTRY_LOADS);
    together.unshift(['.', `node ${ENTRY_LOADS}`, run => startsLoad({ entry, sha, tell, read }, run), []]);
  }
  const shared = async part => {
    const argument = quote(JSON.stringify(part.map(([folder, command]) => [folder, command])));
    const { begun, reason } = await launchAll(sha, `--tests ${argument}`, { onStart: i => tell({ now: [part[i][0]] }), onEnd: (i, run) => part[i][2](run) });
    for (const [, , , group] of part.slice(begun)) leave(group, `the run ended before them: ${reason}`, 'round');
  };
  const alone = async one => { // what its first setup leaves out goes to the next one; what needs more memory runs again with more
    while (one) {
      tell({ now: [one.folder] });
      const repeats = one.group.every(file => entry.open[file]?.reason === AGAIN);
      // Some journeys start a container. The workers without Docker have few places.
      const docker = ['core', 'database'].includes(one.kind);
      // What nobody has run yet serves everybody: on 1 January 2027 such runs waited 139 and 88 minutes among the large ones.
      const options = [docker && '--required-tools=docker', one.large && '--large', repeats ? '--queue-last' : one.large && '--queue-first'].filter(Boolean).join(' ');
      const run = await (one.kind === 'database'
        ? launch(sha, '.', `sh -c ${quote(RUN_DATABASE_TESTS)} sh ${one.group.map(file => `--contract-file ${quote(posix.relative(one.folder, file))}`).join(' ')}`, { minutes: LONGEST, options })
        : launch(sha, one.folder, command(one), { minutes: 45, options }));
      one = !one.large && noMemory(run) ? { ...one, large: true } : finish(one, run);
    }
  };
  for (const file of chosen) busy.add(file);
  try { await Promise.all([...together.length ? [shared(together)] : [], ...groups.filter(({ quickly }) => !quickly).map(alone)]); }
  finally { for (const file of chosen) busy.delete(file); }
}

/** Counts what a finished run on GitHub found green at `sha`. A file that landed again after it stays open, and so do the
 *  tests of the engines: they come back when code of an Agent changes. A red row from an older commit goes with its file.
 *  What was red there runs here first, for its row. */
export function credit(entry, sha, { green, red }) {
  const time = Number(git('show', '-s', '--format=%ct', sha)) * 1000;
  const changed = new Set(lines(git('diff', '--name-only', '--no-renames', sha, entry.sha)));
  const counts = file => entry.open?.[file]?.since <= time && !changed.has(file);
  const taken = green.filter(file => counts(file) && !ENGINE_TEST.test(file));
  for (const file of taken) { delete entry.open[file]; entry.ran[file] = sha; }
  for (const file of red) if (counts(file)) entry.open[file].tried = 1;
  const rows = new Map(Object.values(entry.failures).map(({ file, since }) => [file, since]));
  const cleared = new Set(green.filter(file => rows.has(file) && !changed.has(file) && !entry.open[file] && !ENGINE_TEST.test(file)
    && spawnSync('git', ['merge-base', '--is-ancestor', entry.ran[file] ?? rows.get(file), sha], { cwd: root }).status === 0));
  for (const file of cleared) entry.ran[file] = sha;
  return [`${taken.length} test files off the list, green on GitHub at ${sha.slice(0, 11)}`, ...compare(entry, { failures: new Map(), keep: ({ file }) => !cleared.has(file) }, sha, 'tests')];
}

// ---------------------------------------------------------------- one step on the worker

/** Where to look for the cause of a failure that no earlier run could have seen. */
function firstLook(sha) {
  return spawnSync('git', ['merge-base', '--is-ancestor', FIRST_LOOK, sha], { cwd: root }).status === 0 ? FIRST_LOOK : lines(git('rev-list', '--max-count=300', sha)).at(-1);
}
function lastChange(file) {
  const [sha, subject, lane] = file ? git('log', '-1', '--no-merges', '--invert-grep', `--grep=^Lane: ${OWN_LANE}$`, '--format=%h%x02%s%x02%(trailers:key=Lane,valueonly,separator=%x2C)', '--', file).trim().split('\x02') : [];
  return sha ? { sha, subject, lane, why: `last changed this file, before ${FIRST_LOOK}`, before: true } : undefined;
}

/** An error in a file counts from the check of the package the file belongs to. The check of another package reads the file with
 *  its own settings and reports what is no fault there. A package without a check has only the others. */
const borrowed = (entry, { file, folder }) => Boolean(folder && folder !== packageOf(file) && entry.packages?.[packageOf(file)]);
const laneOf = ({ by: commit }) => commit && !commit.before ? commit.lane || 'no Lane' : undefined;
/** How many errors one package's check found, per Lane: [in product code, in tests]. */
function perLane(entry, folder, chosen = () => true, failures = Object.values(entry.failures)) {
  const lanes = {};
  for (const failure of failures) {
    const lane = laneOf(failure);
    if (lane && failure.folder === folder && !borrowed(entry, failure) && chosen(failure)) (lanes[lane] ??= [0, 0])[Number(inTests(failure))] += 1;
  }
  return lanes;
}

/** New type errors in product code and failed generators go to the Lane whose commit most likely made them, into the file it reads
 *  anyway. The same message in many files has one cause, so it is one letter. Who last changed each file did not make it: unless
 *  they all name one commit, the letter goes to the Lane of this check. */
function tellLanes(failures) {
  const tell = (lane, text) => {
    const file = lane && /^[\w.-]+$/u.test(lane) && join(root, '.project/tmp', lane, 'FROM-P03.md');
    if (file && existsSync(file)) appendFileSync(file, `- ${clock(Date.now())} (check of v0.3): ${text}\n`);
  };
  const likely = ({ by: { sha, subject } = {} }) => `most likely from your ${sha} ${subject}`;
  const alike = Map.groupBy(failures, ({ text }) => text.replace(/^\S+\(\d+\): /u, '').split("'", 2).join("'"));
  const unknown = [];
  for (const group of alike.values()) {
    const files = new Set(group.map(({ file }) => file)).size;
    const many = `${group.length} times in ${files} files: ${group[0].text.slice(0, 400)}`;
    if (files < MANY_FILES) for (const failure of group) tell(laneOf(failure), `new error, ${likely(failure)}: ${failure.text.slice(0, 400)}`);
    else if (group.every(({ by: commit }) => commit?.sha && commit.sha === group[0].by.sha)) tell(laneOf(group[0]), `new error, ${likely(group[0])}, ${many}`);
    else unknown.push(many);
  }
  if (unknown.length) tell(OWN_LANE, `new errors, each message with one cause that is not known yet. Find the commit and tell its Lane. ${unknown.join(' | ')}`);
}

/** Replaces the failures of an entry by those of a new run and returns what changed. `keep` names those the run could not see. */
export function compare(entry, { failures, keep }, sha, name, read) {
  const before = entry.failures;
  const events = [];
  const ranges = new Map();
  // A test runs after its own file landed. Who edited it last, or a file it imports, is seldom the cause.
  const causeOfTest = from => {
    if (!from) return { why: 'cause unknown: red the first time it ran here', before: true, firstRun: true };
    const commits = ranges.get(from);
    if (!commits.length) return { why: 'cause unknown: no commit since it was green' };
    const [{ sha: only, subject, lane }] = commits;
    return commits.length === 1 ? { sha: only.slice(0, 11), subject, lane, why: 'the only commit since it was green' }
      : { why: `cause unknown: one of ${commits.length} commits ${commits.at(-1).sha.slice(0, 11)}..${only.slice(0, 11)}` };
  };
  entry.failures = Object.fromEntries(Object.entries(before).filter(([key, failure]) => keep?.(failure, key)));
  for (const [key, { file, text, times, folder, from = entry.sha ?? null }] of failures) {
    // The check of the file's own package takes over what another one came upon first.
    if (before[key] && (before[key].folder === folder || folder !== packageOf(file))) { entry.failures[key] = { ...before[key], text, times }; continue; }
    if ((from || name !== 'tests') && !ranges.has(from)) ranges.set(from, commitsSince(from ?? firstLook(sha), sha));
    entry.failures[key] = { file, text, times, folder, since: sha, known: Boolean(from),
      by: name === 'tests' && !key.startsWith('start file ') ? causeOfTest(from) : likelyCommit(file ?? '', ranges.get(from), read, from ? undefined : lastChange) };
    if (from) events.push(`NEW ${name} ${text} <- ${by(entry.failures[key].by)}`);
  }
  for (const [key, { text }] of Object.entries(before)) if (!entry.failures[key]) events.push(`GONE ${name} ${text}`);
  return events;
}
const by = commit => !commit ? 'unknown' : commit.sha ? `${commit.sha} ${commit.subject}${commit.lane ? ` (Lane: ${commit.lane})` : ''}, ${commit.why}` : commit.why;

async function step(name) {
  const stateFile = join(root, '../state.json');
  const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
  const entry = state[name] ??= { failures: {} };
  const sha = git('rev-parse', 'HEAD').trim();
  const tell = message => {
    writeFileSync(`${stateFile}.new`, JSON.stringify(state));
    renameSync(`${stateFile}.new`, stateFile);
    process.stdout.write(`${JSON.stringify({ state, ...message })}\n`);
  };
  tell();
  // The floor also holds while a command runs. All of them end with the unit, and what they had not finished is asked for again.
  const watch = setInterval(() => {
    try { needRoom(); } catch (error) {
      clearInterval(watch);
      entry.stopped = error.message;
      tell();
      process.stdout.write('', () => process.exit()); // once everything is sent
    }
  }, 5_000);
  watch.unref();
  try {
    needRoom();
    await install(state, sha);
    await generated({ entry, sha, tell });
    delete entry.stopped;
  } catch (error) {
    entry.stopped = error.message;
  }
  tell();
}

/** Starts a step inside LIMIT, at the newest revision if asked. The unit is named after the folder. One that is still there
 *  belongs to a loop that ended: it is stopped, and what it had finished is in the state file. */
function limited(name, newest) {
  const unit = `landed-check-${basename(dirname(root))}`;
  spawnSync('systemctl', ['--user', 'stop', unit], { stdio: 'ignore' });
  needRoom();
  if (newest) {
    git('fetch', '-q', '--no-tags', 'origin', '+refs/heads/v0.3:refs/remotes/origin/v0.3');
    if (git('rev-parse', 'HEAD') !== git('rev-parse', 'origin/v0.3')) { git('checkout', '-qf', '--detach', 'origin/v0.3'); git('clean', '-fdq'); }
  }
  const temporary = mkdtempSync(join(tmpdir(), 'landed-'));
  const env = { LANDED_CHECK_LIMITED: '1', LANDED_DISK: String(FREE_DISK / 2 ** 30), HSTACK_RUNNING: 'worker', CI: 'true', HAPPIER_TYPESCRIPT_CLI_MEASURE_RSS: '1', PATH: process.env.PATH, TMPDIR: temporary };
  const run = spawnSync('systemd-run', ['--user', '--quiet', '--collect', '--wait', '--pipe', '--slice=happier-jobs.slice', `--unit=${unit}`, ...LIMIT,
    '-p', `WorkingDirectory=${root}`, ...Object.entries(env).flatMap(([key, value]) => ['-E', `${key}=${value}`]), process.execPath, fileURLToPath(import.meta.url), '--step', name], { stdio: 'inherit' });
  rmSync(temporary, { recursive: true, force: true });
  process.exitCode = run.status ?? 1;
}

// ---------------------------------------------------------------- the loop on this host

const STEPS = ['types', 'generated', 'tests'];
const MARK = '\t';
/** One line of a complete list: the failure, how sure the commit is, the commit, its Lane. */
export const row = ({ file, text, by: commit, known, times = 1 }) => [`${text}${times > 1 ? ` (${times} times)` : ''}`, !known ? 'first look' : inTests({ file }) ? 'new in a test' : 'new', commit?.sha ? `${commit.sha.slice(0, 11)} ${commit.subject} [${commit.why}]` : commit?.why ?? 'no commit found', commit?.lane || 'no Lane'].join(MARK);
const WAITS = 'waits for its turn';
const AGAIN = 'they run again, as each night or after a change beside them';
// What a worker can run of these files has run. They aren't open: only an edit brings them back.
const STACK_ONLY = 'needs the Node integration runner';
const LEFT_OUT = 'the configuration leaves it out';
const SKIPPED = 'skipped, no test of it ran';
// A copy of the sources has no built packages, no full Chrome, no Git history and no released version beside it. A case that needs one didn't run; GitHub, which has them, answers.
const UNBUILT = /(?:Cannot find module '[^']*\/|entrypoint modules: |ENOENT: [^']*'[^']*\/)dist(?:\/|')|(?:Cannot find module '|Could not resolve ")@happier-dev(?:-canonical-workspace)?\/|Real built SDK closure is missing|use a full Chrome via|Host system is missing dependencies to run browsers|require native preparation of the target artifacts|The released checkout was not found|Missing DATABASE_URL for|preinstalled pinned managed browser is required|No such image: |Command failed: git rev-parse HEAD/u;
const LACKING = 'needs something that the workers do not have';
const NO_DATABASE = /the server terminated abnormally|terminating connection because of crash of another server process|the database system is (?:in recovery mode|not yet accepting connections|starting up|shutting down)/u;
const IN_PART = 'ran in part, some of its cases did not run';
const ELSEWHERE = {
  [STACK_ONLY]: 'GitHub runs them, workflow "CI — Tests", job "Stack Tests"',
  [LEFT_OUT]: 'they run where their package has a setup for them; the scripts in its package.json name it',
  [LACKING]: 'GitHub runs them, workflow "CI — Tests"',
  [SKIPPED]: 'they run where the program, account, platform or switch is there that their own condition names',
  [IN_PART]: 'the other cases run where the program, platform or switch is there that their own condition names',
};
/** How many test files landed and did not run yet, and since when. */
export function untried({ open = {} } = {}) {
  const since = Object.values(open).filter(({ reason }) => reason === WAITS).map(one => one.since);
  return since.length ? `${since.length} edited test files are waiting to be checked, red or green is not known, three quarters of a round are the last landed and a quarter the oldest; the oldest landed ${clock(since.reduce((a, b) => Math.min(a, b)))}` : '';
}
/** What the next rounds take, by why it waits. */
function waitingFor({ open = {}, ran = {} } = {}) {
  const kinds = Object.entries(open).filter(([, { next }]) => next === 'round')
    .map(([file, { reason }]) => reason === AGAIN ? 'repeat' : reason !== WAITS ? 'unfinished' : ran[file] ? 'changed' : 'never');
  const count = kind => kinds.filter(one => one === kind).length;
  return `${count('never')} test files that never ran, ${count('changed')} changed since their last run, ${count('unfinished')} whose last run gave no result, ${count('repeat')} scheduled repeats`;
}
const elsewhere = ({ open = {} } = {}) => Object.entries(open).filter(([, { reason }]) => ELSEWHERE[reason]);
const clock = time => `${new Date(time).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

const standsStill = ({ since, reason }) => `standing still since ${clock(since)}, ${reason.replace(/\s*\n\s*/gu, ' | ')}`;
const OWN_LINE = 'LANDED (writes this line itself): generated files:';

/** What the time went into, in its order: the way to the first compiler run, each of them, and what is left. */
function took({ seconds, waited, prepared, projects = [], worker }) {
  const split = prepared !== undefined;
  const way = split ? [`waiting for a place ${waited} s`, `copying and preparing ${prepared} s`] : [];
  const rest = seconds - [...way, ...projects].reduce((sum, one) => sum + Number(/ (\d+) s$/u.exec(one)?.[1] ?? 0), 0);
  return [...way, ...projects, ...projects.length && rest > 60 ? [`${split ? 'other work' : 'not split'} ${rest} s`] : [], ...worker ? [`on ${worker}`] : []].join(', ');
}

/** Results are of different ages: what was read at the newest commit, at which older ones, and never. Each with its own errors. */
function apart(name, entry, newest) {
  const [what, done, bad] = name === 'types' ? ['packages', 'read', 'errors'] : ['test files', 'run', 'red'];
  const readAt = name === 'types' ? new Map(Object.entries(entry.packages ?? {}).filter(([, one]) => one.sha).map(([folder, one]) => [folder, one.sha])) : new Map(Object.entries(entry.ran ?? {}));
  const all = Object.keys(entry.packages ?? {}).length;
  const errors = Map.groupBy(Object.entries(entry.failures).filter(([, failure]) => !borrowed(entry, failure)), ([key, { folder, file }]) => key.startsWith('start file ') ? 'start' : readAt.get(name === 'types' ? folder : file));
  const wrong = sha => errors.get(sha)?.length ?? 0;
  const starts = wrong('start') ? [`start files that do not load: ${wrong('start')}`] : entry.startsLoaded?.sha === newest ? [`all ${entry.startsLoaded.count} start files load`] : [];
  if (!readAt.size && !all) return starts;
  const older = [...Map.groupBy([...readAt.values()].filter(sha => sha !== newest), sha => sha)].map(([sha, { length }]) => [sha, length]).sort((a, b) => b[1] - a[1]);
  const sum = i => older.reduce((total, one) => total + (i ? one[1] : wrong(one[0])), 0);
  const unread = Object.keys(entry.packages ?? {}).filter(folder => !readAt.has(folder));
  const inPart = Object.entries(entry.open ?? {}).filter(([file, { next }]) => next === 'part' && readAt.get(file) === newest).length;
  return [
    `at this commit: ${[...readAt.values()].filter(sha => sha === newest).length}${all ? ` of ${all}` : ''} ${what} ${done}${inPart ? `, ${inPart} of them in part` : ''}, ${wrong(newest)} ${bad}`,
    ...older.length ? [`at older commits: ${sum(1)} ${what}, ${sum(0)} ${bad} (${older.map(([sha, number]) => `${sha.slice(0, 11)}: ${number} ${what}, ${wrong(sha)} ${bad}`).join('; ')})`] : [],
    ...unread.length ? [`never read: ${unread.length} packages (${unread.slice(0, 5).join(', ')}${unread.length > 5 ? ', ...' : ''})`] : [],
    ...starts,
  ];
}

/** A line of LANDED-types.txt stays until the next reading of its package has ended, so the file says how old each one is. */
export function lastChecked({ packages = {}, failures = {}, clean, whole } = {}) {
  const at = ({ sha, source }) => `${sha}, made of ${source}`;
  const build = `# last clean of ${CURRENT}, product code of apps/cli and all packages: ${clean ? at(clean) : 'none yet'}${whole?.red.length ? `. The newest that was read whole is not clean: ${at(whole)}, errors in ${whole.red.join(', ')}` : ''}\n`;
  const named = new Set([...LARGE, ...Object.values(failures).map(({ folder }) => folder)]);
  const own = Object.entries(packages).filter(([folder, one]) => named.has(folder) && one.sha).sort(([, a], [, b]) => (a.read ?? 0) - (b.read ?? 0));
  return build + own.map(([folder, one]) => `# ${folder}: last checked ${clock(one.read ?? one.began)} at ${one.sha.slice(0, 11)}${one.reason ? `; ${one.reason}` : ''}\n`).join('');
}

/** What people read: the state of each step, what is new, and older failures as numbers per folder. */
export function render(state, { running = {}, landing, note, restart }) {
  const out = ['# What has landed on v0.3: generated files, types, tests', '', ...state.still ? [`**Generated files: ${standsStill(state.still)}`.replace(', ', '**, '), ''] : [], ...note ? [note, ''] : []];
  out.push('The follower runs edited or added test files and retries red or interrupted ones. It says nothing about the other tests: whole runs of every package are on GitHub, workflow "CI — Tests" (.github/workflows/tests.yml).', '');
  const red = name => Object.values(state[name]?.failures ?? {}).filter(failure => !borrowed(state[name], failure)).length;
  out.push(`Red now: ${red('types')} type errors, ${red('tests')} tests. Waiting to be checked: ${waitingFor(state.tests)}.`, '');
  const active = Object.entries(running).map(([name, { since, now }]) => `${name}${now?.size ? ` of ${[...now].map(([folder, start]) => `${folder} since ${clock(start)}`).join(', ')}` : ` since ${clock(since)}`}`);
  if (active.length) out.push(`Running now: ${active.join('; ')}. Everything below is what was finished before.`, '');
  const gaps = [];
  for (const name of STEPS) {
    const entry = state[name];
    const own = [...entry?.stopped ? [`${name}: ${entry.stopped}`] : [], ...entry?.starts ? [entry.starts] : [], ...entry?.unbuilt ? [entry.unbuilt] : [], ...entry?.notRun ?? []];
    gaps.push(own);
    if (!entry?.sha) { out.push(`- **${name}**: not run yet`); continue; }
    const open = Object.entries(entry.open ?? {}).filter(([, { reason }]) => reason !== WAITS && !ELSEWHERE[reason]);
    if (untried(entry)) own.push(`tests: ${untried(entry)}`);
    for (const [group, files] of Map.groupBy(open, ([file, { reason }]) => `tests of ${packageOf(file)}: ${reason}`)) {
      const names = files.map(([file]) => posix.relative(packageOf(file), file));
      own.push(`${group}: ${group.endsWith(AGAIN) ? `${names.length} files` : names.join(', ')}`);
    }
    const packages = Object.entries(entry.packages ?? {});
    const waiting = packages.filter(([, one]) => one.sha !== entry.sha && !(one.tried === entry.sha && one.reason));
    for (const [folder, { reason }] of packages) if (reason) own.push(`types of ${folder}: ${reason}`);
    if (waiting.length) own.push(`types of ${waiting.length} packages at this revision, they wait for their turn: ${waiting.map(([folder]) => folder).slice(0, 5).join(', ')}${waiting.length > 5 ? ', ...' : ''}`);
    const count = Object.values(entry.failures).filter(failure => !borrowed(entry, failure)).length;
    const newest = entry.at ?? entry.sha;
    const parts = apart(name, entry, newest);
    // A round's files count only once the follower has seen them arrive.
    const missing = name === 'generated' && entry.landed !== entry.sha && (entry.notLanded ?? `what was out of date at ${entry.sha.slice(0, 11)} is not on v0.3 yet`);
    out.push(`- **${name}**: ${missing ? 'NOT LANDED, ' : ''}${own.length ? 'NOT COMPLETE' : count ? parts.length ? 'NOT GREEN' : `${count} failures` : missing ? 'made' : 'green'} at ${newest.slice(0, 11)}${name === 'types' ? `, which is ${entry.source ?? 'a commit of v0.3'} with its generated files: what landed after that is not in here` : ''}${entry.notes?.length ? ` (${entry.notes.join(', ')})` : ''}`);
    out.push(...parts.map(part => `  - ${part}`));
    const settled = elsewhere(entry).length;
    if (settled) out.push(`  - not open here: ${settled} test files, listed below with who runs the rest`);
    // Nothing else looks at these files, so what is wrong with them stays here until it is repaired.
    if (name === 'generated') out.push(...[missing, ...Object.values(entry.failures).map(({ text }) => text)].filter(Boolean).map(text => `  - ${text.slice(0, 1500)}`));
    // An error counts where its file lives, and once, as in the lists by Lane.
    const errors = Map.groupBy(Object.values(entry.failures).filter(failure => !borrowed(entry, failure)), ({ file }) => packageOf(file));
    const found = (folder, tests) => (errors.get(folder) ?? []).filter(one => inTests(one) === tests);
    const sum = (folder, tests) => found(folder, tests).length;
    const told = (folder, tests) => {
      const places = found(folder, tests).reduce((total, { times = 1 }) => total + times, 0);
      return `${sum(folder, tests)}${places > sum(folder, tests) ? ` (in ${places} places)` : ''}`;
    };
    const reading = new Map(Object.entries(running).flatMap(([key, { now }]) => key.startsWith(name) ? [...now ?? []] : []));
    const shown = packages.filter(([folder, one]) => FIRST.includes(folder) || errors.has(folder) || one.reason || reading.has(folder));
    if (shown.length) out.push('', '| package | different errors in product code | in tests | seconds | memory and time of its compiler runs, worker | read at |', '|---|---|---|---|---|---|');
    const order = ([folder]) => (FIRST.indexOf(folder) + FIRST.length + 1) % (FIRST.length + 1);
    for (const [folder, one] of shown.sort((a, b) => order(a) - order(b) || sum(b[0], false) - sum(a[0], false) || sum(b[0], true) - sum(a[0], true))) {
      const now = [`${one.sha?.slice(0, 11) ?? 'not run yet'}${one.reason ? `, tried ${one.tried.slice(0, 11)} and interrupted, see below` : ''}`, ...reading.has(folder) ? [`next reading runs since ${clock(reading.get(folder))}`] : []].join(', ');
      const counts = one.sha ? `${told(folder, false)} | ${told(folder, true)}` : ' | ';
      out.push(`| ${folder} | ${counts} | ${one.seconds ?? ''} | ${took(one)} | ${now} |`);
    }
    const clean = packages.filter(([folder, one]) => one.sha && !shown.some(([other]) => other === folder)).length;
    if (packages.length) out.push('', `${clean} more packages had no error when they were last read.`, '');
  }
  if (landing && !landing.includes('NOT landed')) out.push(`- ${landing}`);
  const all = STEPS.flatMap(name => Object.values(state[name]?.failures ?? {}).filter(failure => !borrowed(state[name], failure)).map(failure => ({ ...failure, fresh: failure.known && failure.since === (state[name].packages?.[failure.folder]?.sha ?? state[name].sha) })));
  const byLane = (title, list) => {
    if (!list.length) return;
    out.push('', `## ${title} (${list.length})`);
    for (const [lane, own] of [...Map.groupBy(list, ({ by: commit }) => commit?.lane || 'no Lane')].sort(([a], [b]) => a.localeCompare(b))) {
      out.push('', `### ${lane} (${own.length})`, ...own.map(({ text, by: commit }) => `- ${text.slice(0, 220)} <- ${commit?.sha ? `${commit.sha.slice(0, 11)} ${commit.why}` : by(commit)}`));
    }
  };
  byLane('New at this revision', all.filter(failure => failure.fresh));
  if (gaps.flat().length) out.push('', '## Not run', ...gaps.flat().map(gap => `- not run: ${gap}`));
  const settled = elsewhere(state.tests);
  if (settled.length) out.push('', `## Not open here: another setup runs the rest of these test files (${settled.length})`);
  for (const [reason, files] of Map.groupBy(settled, ([, one]) => one.reason)) {
    out.push(`- ${reason}: ${ELSEWHERE[reason]} (${files.length})`);
    for (const [folder, own] of Map.groupBy(files, ([file]) => packageOf(file))) out.push(`  - ${folder}: ${own.map(([file]) => posix.relative(folder, file)).join(', ')}`);
  }
  const older = all.filter(failure => !failure.fresh);
  const near = older.filter(laneOf);
  // What the last reading of each package changed. A Lane without errors stays for as long as it has a change to show.
  const found = Map.groupBy(Object.values(state.types?.failures ?? {}), ({ folder }) => folder);
  const changes = Object.entries(state.types?.packages ?? {}).filter(([, { change }]) => change).map(([folder, { change }]) => ({ ...change, now: perLane(state.types, folder, undefined, found.get(folder) ?? []) }));
  const open = Map.groupBy(all.filter(laneOf), laneOf);
  const total = (lane, key, i) => changes.reduce((sum, one) => sum + (one[key][lane]?.[i] ?? 0), 0);
  const count = (lane, i) => (open.get(lane) ?? []).filter(one => Number(inTests(one)) === i).length;
  const told = (lane, i) => {
    const now = count(lane, i);
    const before = now - total(lane, 'now', i) + total(lane, 'before', i);
    const fresh = total(lane, 'fresh', i);
    return `${before === now ? '' : `${before} → `}${now}${fresh ? `, new ${fresh}` : ''}`;
  };
  const lanes = [...new Set([...open.keys(), ...changes.flatMap(({ before }) => Object.keys(before))])];
  if (lanes.length) out.push('', `## Open by Lane: the file or one it imports changed since ${FIRST_LOOK}`, 'The commit is the nearest change, not proof. 57 → 41, new 2: before and after the last reading, and how many of the 41 are new. Those in tests are only in the complete lists.', '',
    '| Lane | in product code | in tests |', '|---|---|---|', ...lanes.sort((a, b) => count(b, 0) - count(a, 0) || count(b, 1) - count(a, 1)).map(lane => `| ${lane} | ${told(lane, 0)} | ${told(lane, 1)} |`));
  byLane('Open in product code, by Lane', near.filter(one => !inTests(one)));
  const firstRuns = [...Map.groupBy(older.filter(({ by: commit }) => commit?.firstRun), ({ file }) => file)];
  if (firstRuns.length) out.push('', `## Tests that were red the first time they ran here (${firstRuns.length} files)`, 'The cause is unknown.', '',
    ...firstRuns.map(([, [{ text }, ...others]]) => `- ${text.slice(0, 400)}${others.length ? ` (and ${others.length} more in this file)` : ''}`));
  const rest = Map.groupBy(older.filter(({ by: commit }) => !commit || commit.before && !commit.firstRun), ({ file }) => file ? posix.dirname(file).split('/').slice(0, 5).join('/') : 'no file');
  if (rest.size) out.push('', `## Open and nobody's: no change near them since ${FIRST_LOOK}. Number per folder`, ...[...rest].sort((a, b) => b[1].length - a[1].length).map(([folder, list]) => `- ${list.length} ${folder}`));
  const others = Object.values(state.types?.failures ?? {}).filter(failure => borrowed(state.types, failure));
  if (others.length) out.push('', `Left out, because the package's own check does not report them: ${[...Map.groupBy(others, ({ file, folder }) => `in files of ${packageOf(file)} from the check of ${folder}`)].map(([where, list]) => `${list.length} ${where}`).join('; ')}.`);
  if (all.length) out.push('', 'Complete lists beside this file: LANDED-types.txt, LANDED-generated.txt, LANDED-tests.txt (failure, commit, Lane; separated by tabs).');
  return `${[...out, '', restart].join('\n')}\n`;
}

async function follow(folder) {
  const get = name => git('config', '--default', '', '--get', `happier.landed${name}`).trim();
  const steps = (get('Steps') || STEPS.join(' ')).split(' ');
  const lands = get('Lands') === 'generated';
  const restart = 'Restart: `systemctl --user restart landed-check` on the development host; its output: `journalctl --user -u landed-check`.';
  mkdirSync(folder, { recursive: true });
  const write = (name, text) => { writeFileSync(join(folder, `${name}.new`), text); renameSync(join(folder, `${name}.new`), join(folder, name)); };
  // The last known state, so that a restart or an unreachable worker does not look like an empty result.
  const state = existsSync(join(folder, 'landed-state.json')) ? JSON.parse(readFileSync(join(folder, 'landed-state.json'), 'utf8')) : {};
  let landing = '';
  const running = {};
  const publish = () => {
    write('landed-state.json', JSON.stringify(state));
    for (const name of steps) write(`LANDED-${name}.txt`, `${name === 'types' ? lastChecked(state.types) : ''}${untried(state[name]) && `NOT COMPLETE, a file that is not in this list is not green for that: ${untried(state[name])}\n`}${Object.values(state[name]?.failures ?? {}).filter(failure => !borrowed(state[name], failure)).sort((a, b) => inTests(a) - inTests(b)).map(failure => `${row(failure)}\n`).join('')}`);
    write('LANDED.md', render(state, { running, landing, note: get('Note'), restart }));
  };
  const heard = (name, { now, events, notes = {} }) => {
    for (const [app, text] of Object.entries(notes)) writeOwnLine(join(folder, 'NOW.md'), `LANDED (writes this line itself): types of ${app}:`, text);
    if (now) running[name].now = new Map(now.map(one => [one, running[name].now?.get(one) ?? Date.now()]));
    if (events?.length) appendFileSync(join(folder, 'LANDED.log'), events.map(event => `${clock(Date.now())} ${event}\n`).join(''));
    publish();
  };
  const local = async (name, step, revision, own = name) => {
    for (;;) {
      const entry = state[name] ??= { failures: {} };
      running[own] = { since: Date.now() };
      try {
        git('fetch', '-q', '--no-tags', 'origin', `+refs/heads/v0.3:${NEWEST}`);
        const results = join(folder, 'landed-github.json'); // from scripts/landed/github.mjs, for the rounds that begin after it
        if (name === 'tests' && entry.sha && existsSync(results)) {
          const runs = JSON.parse(readFileSync(results, 'utf8'));
          rmSync(results);
          for (const [sha, found] of runs) heard(own, { events: credit(entry, sha, found) });
        }
        await step({ entry, sha: revision(), tell: message => heard(own, message ?? {}) });
        delete entry.stopped;
      } catch (error) {
        entry.stopped = error.message;
      }
      delete running[own];
      publish();
      await new Promise(next => setTimeout(next, MINUTE));
    }
  };
  const remote = async name => {
    const [worker, home] = [get('Worker'), get('WorkerDir')];
    for (;;) {
      const started = Date.now();
      running[name] = { since: started };
      publish();
      const errors = join(folder, `landed-${name}.err`);
      const settings = `LANDED_MEMORY=${get('Memory') || '16G'} LANDED_DISK=${get('Disk') || '9'}`;
      const inner = `cd ${home}/repo && export PATH=${home}/bin:$PATH TMPDIR=${home}/tmp ${settings} && exec node scripts/landed/check.mjs --step ${name} newest`;
      let patches;
      const run = await sh(`${worker === 'here' ? 'sh -c' : `ssh -o BatchMode=yes -o ServerAliveInterval=30 ${worker}`} ${quote(inner)} 2>${quote(errors)}`, { minutes: 750, onLine: line => {
        let message;
        try { message = JSON.parse(line); } catch { return; } // cut off with the connection: the next round makes it again
        if (message.state) state[name] = { ...message.state[name], landed: state[name]?.landed, notLanded: state[name]?.notLanded };
        patches ??= message.patches;
        if (message.events?.length) tellLanes(Object.values(state[name].failures).filter(({ since, known }) => known && since === state[name].sha));
        heard(name, message);
      } });
      delete running[name];
      if (run.code !== 0) state[name] = { failures: {}, ...state[name], stopped: tail(readFileSync(errors, 'utf8')) || run.reason };
      let still = run.code !== 0 && state[name].stopped;
      if (run.code === 0 && patches) {
        landing = await land(patches, state[name].sha, folder, lands, state[name].missing).catch(error => `generated files NOT landed: ${error.message}`);
        // A state that could not be delivered stays open like files that did not land: an unchanged source makes nothing again.
        if (/not landed|stays: (?!not every)/iu.test(landing)) state[name].notLanded = `${landing} (${Object.keys(patches).join(', ')})`.replace(/\s*\n\s*/gu, ' | ');
        else {
          state[name].landed = state[name].sha;
          delete state[name].notLanded;
        }
        appendFileSync(join(folder, 'LANDED.log'), `${clock(Date.now())} ${landing}\n`);
        if (/NOT landed|stays: /u.test(landing)) still = [landing, ...Object.values(state[name].failures).map(({ text }) => text)].join(' | ').replace(/\s*\n\s*/gu, ' | ');
      }
      // Everybody builds from these files, so the page begins with it, counted from the end of the last good round.
      // A repeated worker report can have no patches. It cannot resolve a failed landing or a failed generator.
      if (still) state.still = { since: state.still?.since ?? state.lastGood ?? started, reason: still.slice(0, 2000) };
      else if (patches || !(state[name]?.notLanded || Object.keys(state[name]?.failures ?? {}).length)) { delete state.still; state.lastGood = Date.now(); }
      // Gone after a good round. No Stack starts anew without these files, so after a quarter of an hour the coordinator is asked.
      writeOwnLine(join(folder, 'NOW.md'), OWN_LINE, state.still && `${Date.now() - state.still.since > 15 * MINUTE ? 'NEEDS P03: ' : ''}${standsStill(state.still)}`);
      publish();
      await new Promise(next => setTimeout(next, Math.max(5_000, MINUTE - (Date.now() - started))));
    }
  };
  const busy = new Set();
  const loops = { generated: () => remote('generated'), tests: () => Promise.all([...Object.keys(KINDS), ...Array(TEST_PLACES - 1).fill('ordinary')].map((only, i) => local('tests', options => tests({ ...options, only, busy }), () => git('rev-parse', NEWEST).trim(), `tests (${only}${i < Object.keys(KINDS).length ? '' : ` ${i}`})`))),
    // One that waits long for a place holds up no other.
    types: () => Promise.all([...LARGE, undefined, BUILD].map(large => local('types', options => large === BUILD ? builds(options) : types({ ...options, large }), () => {
      const newest = git('ls-remote', '--exit-code', 'origin', CURRENT).split(MARK)[0];
      state.types.source = git('merge-base', NEWEST, newest).slice(0, 11);
      return large === BUILD ? newest : nextCommit(state.types, large, newest, state.types.source);
    }, large === BUILD ? 'types (builds of the packages)' : large ? `types (${large})` : 'types (small packages)'))) };
  // What Stacks built on a worker is none of the launcher's files, so no run cleans it up.
  const sweep = async worker => {
    for (;;) {
      const run = await sh(`apps/stack/bin/hstack-exec --target=${worker} --base=${NEWEST} -- node --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs apps/stack/scripts/utils/dev_targets/worker_disk_reclaim.mjs`, { minutes: 60 });
      appendFileSync(join(folder, 'LANDED.log'), `${clock(Date.now())} disk of ${worker}: ${tail(run.output) || run.reason}\n`);
      await new Promise(next => setTimeout(next, 60 * MINUTE));
    }
  };
  await Promise.all([...steps.map(name => loops[name]()), ...get('Sweeps').split(' ').filter(Boolean).map(sweep)]);
}
const quote = text => `'${text.replaceAll("'", "'\\''")}'`;

/** Points CURRENT, on origin and in this checkout where repo-dev reads it, at a source with the generated files made from it.
 *  The landed commit is no such thing: others land source while the files are made. So this makes a commit of its own. The one
 *  before is its second parent, and without force Git only moves the ref forward. */
async function moveCurrent(patches, sha, folder, { needed, site }) {
  if (needed.length) return `; ${CURRENT} stays: not every generator ran`;
  const patch = join(folder, 'generated.all.patch');
  writeFileSync(patch, Object.values(patches).join(''));
  const run = await sh(`set -e
    git read-tree ${sha}; [ ! -s ${quote(patch)} ] || git apply --cached ${quote(patch)}; tree=$(git write-tree)
    before=$(git ls-remote origin ${CURRENT} | cut -f1)
    if [ -n "$before" ]; then
      git fetch -q --no-tags --no-write-fetch-head origin ${CURRENT}
      [ "$(git rev-parse "$before^{tree}")" != "$tree" ] || { echo "$before"; exit 0; }
    fi
    made=$(printf 'chore(generated): %s with its generated files\n\nLane: LANDED-CHECK\n' ${sha.slice(0, 11)} | git commit-tree "$tree" -p ${sha} \${before:+-p "$before"})
    git push -q --no-follow-tags origin "$made:${CURRENT}"
    git -c core.logAllRefUpdates=always fetch -q --no-tags --no-write-fetch-head --no-auto-maintenance origin ${CURRENT}:${CURRENT}
    echo "$made"`, { env: { GIT_INDEX_FILE: join(folder, 'generated.index') } });
  return run.code === 0 ? `; ${CURRENT} is at ${run.output.trim().slice(-40, -29)}, made of ${sha.slice(0, 11)}${site.length ? `, with older files of ${site.join(', ')}` : ''}` : `; ${CURRENT} stays: ${(run.output.trim() || run.reason).replace(/\s*\n\s*/gu, ' | ').slice(0, 600)}`;
}

/** Lands the generated files that nobody changed since they were made. Those of one script import each other, so they land
 *  together or not at all. The next revision makes the others again. */
export async function land(patches, sha, folder, really = true, missing = { needed: [], site: [] }) {
  const current = really ? await moveCurrent(patches, sha, folder, missing) : '';
  if (!Object.keys(patches).length) return `the generated files were current at ${sha.slice(0, 11)}${current}`;
  git('fetch', '-q', '--no-tags', 'origin', `+refs/heads/v0.3:${NEWEST}`);
  const moved = new Set(lines(git('diff', '--no-renames', '--name-only', sha, NEWEST)));
  const [patch, message] = [join(folder, 'generated.patch'), join(folder, 'generated.message')];
  writeFileSync(message, 'chore(generated): refresh generated files\n\nLane: LANDED-CHECK\n');
  const { writerOf } = await import('./generated.mjs');
  const changed = new Set(Object.keys(patches).filter(path => moved.has(path)).map(path => writerOf(path) ?? path));
  const own = Object.keys(patches).filter(path => !changed.has(writerOf(path) ?? path));
  writeFileSync(patch, own.map(path => patches[path]).join(''));
  const dropped = Object.keys(patches).length - own.length;
  const count = `${own.length} generated files made at ${sha.slice(0, 11)}${dropped ? `, without ${dropped} that changed since, or the others of their script` : ''}`;
  if (!own.length || !really) return `${count}: not landed${own.length ? ', the patch is generated.patch beside this file' : ''}${current}`;
  // They were written from everything landed up to that revision, so an older line in them may go.
  const merged = own.map(path => `--merged ${quote(`${path}@${sha}`)}`).join(' ');
  const run = await sh(`node ${quote(join(root, 'scripts/git/commitFromPrivateIndex.mjs'))} --message-file ${quote(message)} ${merged} --patch-file ${quote(patch)}`);
  return run.code === 0 ? `${count}: landed ${clock(Date.now())}${current}` : `${count}: NOT landed ${clock(Date.now())}: ${run.output.trim().slice(0, 1500)}${current}`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, value, newest] = process.argv.slice(2);
  try {
    if (mode === '--step' && value === 'generated') await (process.env.LANDED_CHECK_LIMITED ? step : limited)(value, newest === 'newest');
    else if (mode === '--follow' && value) await follow(resolve(value));
    // Inside a run of the launcher.
    else if (mode === '--types' && value) await each(process.argv.slice(3).map(folder => [folder, 'pnpm --silent run typecheck']), 20);
    else if (mode === '--tests' && value) await each(JSON.parse(value), 15);
    else throw new Error(`Usage: ${basename(process.argv[1])} --follow DIR | --step generated [newest]`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
