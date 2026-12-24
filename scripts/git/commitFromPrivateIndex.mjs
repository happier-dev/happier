#!/usr/bin/env node
// Lands named files, or a patch, on v0.3 from a checkout that many people edit at the same time.
// Each file is merged three ways: its bytes here, the version this checkout started from, and the
// newest landed version. After the push the checkout moves on the same way and keeps every open edit.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BRANCH = 'refs/heads/v0.3';
const ORIGIN = 'refs/remotes/origin/v0.3';
const usage = `Usage: node scripts/git/commitFromPrivateIndex.mjs --message-file FILE [--dry-run] [--merged FILE]... (--patch-file PATCH | -- <files>)
       node scripts/git/commitFromPrivateIndex.mjs --catch-up`;

function openRepo(cwd) {
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_LITERAL_PATHSPECS']) delete process.env[name];
  const raw = (args, { input, index, exits = [0], encoding = 'utf8', at = cwd, literal = true } = {}) => {
    const run = spawnSync('git', args, { cwd: at, input: input && Buffer.from(input), encoding, maxBuffer: 2 ** 31 - 1,
      env: { ...process.env, LC_ALL: 'C', ...(literal && { GIT_LITERAL_PATHSPECS: '1' }), ...(index && { GIT_INDEX_FILE: index }) } });
    if (run.error) throw run.error;
    if (!exits.includes(run.status)) throw Object.assign(new Error(`git ${args[0]}: ${String(run.stderr).trim() || run.signal}`), { status: run.status });
    return run;
  };
  const root = raw(['rev-parse', '--show-toplevel']).stdout.trim();
  const git = (args, options) => raw(args, { at: root, ...options }).stdout;
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
  const rev = name => git(['rev-parse', '--verify', '--quiet', `${name}^{commit}`]).trim();
  return { root, common, git, raw: (args, options) => raw(args, { at: root, ...options }), rev };
}

// A version of a file is "<mode> <blob>", or undefined when it does not exist.
const list = text => text.split('\0').filter(Boolean);
const inputPaths = names => names.map(name => `${name}\0`).join('');

function versions({ git }, tree, names) {
  const found = new Map();
  for (let i = 0; i < names.length; i += 500) {
    for (const row of list(git(['ls-tree', '-r', '-z', tree, '--', ...names.slice(i, i + 500)]))) {
      const [meta, name] = row.split('\t');
      const [mode, , blob] = meta.split(' ');
      found.set(name, `${mode} ${blob}`);
    }
  }
  return found;
}

function indexVersions({ git }, index) {
  return new Map(list(git(['ls-files', '-s', '-z'], { index })).map(row => {
    const [meta, name] = row.split('\t');
    return [name, meta.split(' ').slice(0, 2).join(' ')];
  }));
}

/** The files as they are in the checkout now. */
function drafts(repo, names, scratch) {
  const index = join(scratch, 'drafts');
  rmSync(index, { force: true });
  const files = names.filter(name => {
    const stat = lstatSync(join(repo.root, name), { throwIfNoEntry: false });
    return stat && !stat.isDirectory();
  });
  if (!files.length) return new Map();
  repo.git(['update-index', '--add', '-z', '--stdin'], { index, input: inputPaths(files) });
  return indexVersions(repo, index);
}

const indexInfo = entries => [...entries].map(([name, version]) =>
  (version ? `${version}\t${name}` : `0 ${'0'.repeat(40)}\t${name}`) + '\0').join('');

function changes({ git }, from, to) {
  const rows = list(git(['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', from, to]));
  const version = (mode, blob) => mode === '000000' ? undefined : `${mode} ${blob}`;
  return Array.from({ length: rows.length / 2 }, (_, i) => {
    const [oldMode, newMode, oldBlob, newBlob] = rows[2 * i].slice(1).split(' ');
    return { name: rows[2 * i + 1], from: version(oldMode, oldBlob), to: version(newMode, newBlob) };
  });
}

const blobOf = version => version.split(' ')[1];

function hunks({ git }, from, to) {
  const diff = git(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-indent-heuristic', '--inter-hunk-context=0', '-U0',
    blobOf(from), blobOf(to)], { encoding: 'latin1' });
  if (/^Binary files /mu.test(diff)) return;
  return [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@.*\n((?:[-+\\].*(?:\n|$))*)/gmu)]
    .map(([, oldStart, oldCount = 1, newStart, newCount = 1, body]) => ({
      oldStart: +oldStart, oldCount: +oldCount, newStart: +newStart, newCount: +newCount,
      lines: sign => body.split('\n').filter(line => line[0] === sign).map(line => line.slice(1)),
    }));
}

/** Whether the draft still has every change that landed between base and landed. */
function contains(repo, draft, base, landed) {
  const landedHunks = hunks(repo, base, landed);
  const edits = hunks(repo, landed, draft);
  if (!landedHunks || !edits) return false;
  return !landedHunks.some(hunk => edits.some(edit => {
    if (hunk.newCount) {
      return Math.max(hunk.newStart, edit.oldStart) < Math.min(hunk.newStart + hunk.newCount, edit.oldStart + edit.oldCount);
    }
    const start = edit.oldCount ? edit.oldStart - 1 : edit.oldStart;
    return start <= hunk.newStart && hunk.newStart <= start + edit.oldCount
      && edit.lines('+').some(line => hunk.lines('-').includes(line));
  }));
}

/** The draft plus everything that landed since base. `false` when both changed the same lines. */
function combine(repo, draft, base, landed) {
  if (draft === landed || base === landed) return draft;
  if (draft === base) return landed;
  if (!draft || !base || !landed) return false;
  if ([draft, base, landed].some(version => !version.startsWith('100'))) return false;
  const [draftMode, baseMode, landedMode] = [draft, base, landed].map(version => version.split(' ')[0]);
  const mode = draftMode === baseMode ? landedMode : draftMode;
  if (contains(repo, draft, base, landed)) return `${mode} ${blobOf(draft)}`;
  const dir = mkdtempSync(join(tmpdir(), 'happier-merge-'));
  try {
    const files = [draft, base, landed].map((version, i) => {
      writeFileSync(join(dir, String(i)), repo.git(['cat-file', 'blob', blobOf(version)], { encoding: 'buffer' }));
      return join(dir, String(i));
    });
    // 1 to 127 is the number of conflicts, 255 a file Git cannot merge.
    const merged = repo.raw(['merge-file', '-p', ...files], { encoding: 'buffer', exits: Array.from({ length: 256 }, (_, i) => i) });
    if (merged.status !== 0) return false;
    return `${mode} ${repo.git(['hash-object', '-w', '--stdin'], { input: merged.stdout }).trim()}`;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// A file whose open edit conflicts with a landed change keeps its bytes. Its hold remembers which
// landed version the edit started from, so that landing the file later cannot undo that change.
const holdFile = (repo, name) => join(repo.common, 'p03-checkout-holds', createHash('sha256').update(name).digest('hex'));
function holdOf(repo, name) {
  try { return JSON.parse(readFileSync(holdFile(repo, name), 'utf8')).from; }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
}
function setHold(repo, name, from, to) {
  const file = holdFile(repo, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.new`, JSON.stringify({ path: name, from, to }) + '\n');
  renameSync(`${file}.new`, file);
}
const clearHold = (repo, name) => rmSync(holdFile(repo, name), { force: true });

const fingerprint = file => {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  return stat && `${stat.ino} ${stat.size} ${stat.mtimeMs}`;
};

/** Moves the checkout from its HEAD to a landed commit. Can be repeated after an interruption. */
function advance(repo, to, scratch, merged = [], from = repo.rev('HEAD')) {
  const { root, git } = repo;
  if (from === to) return;
  const all = changes(repo, from, to);
  const held = [];
  for (let rows = all; rows.length;) {
    const before = new Map(rows.map(({ name }) => [name, fingerprint(join(root, name))]));
    const here = drafts(repo, rows.map(row => row.name), scratch);
    const write = new Map();
    for (const { name, from: old, to: landed } of rows) {
      const draft = here.get(name);
      const start = holdOf(repo, name);
      const base = start ? versions(repo, start, [name]).get(name) : old;
      const next = merged.includes(name) ? draft : combine(repo, draft, base, landed);
      if (next === false) { setHold(repo, name, start ?? from, to); held.push(name); continue; }
      if (start) clearHold(repo, name);
      if (next !== draft) write.set(name, next);
    }
    // Somebody may have saved a file since it was read. Look at that one again.
    const moved = name => fingerprint(join(root, name)) !== before.get(name);
    const again = new Set([...write.keys()].filter(moved));
    const files = [...write].filter(([name]) => !again.has(name));
    const index = join(scratch, 'write');
    rmSync(index, { force: true });
    const present = files.filter(([, version]) => version);
    if (present.length) {
      git(['update-index', '-z', '--index-info'], { index, input: indexInfo(present) });
      git(['checkout-index', '-f', '-z', '--stdin'], { index, input: inputPaths(present.map(([name]) => name)) });
    }
    for (const [name, version] of files) if (!version) rmSync(join(root, name), { force: true });
    rows = rows.filter(({ name }) => again.has(name));
  }
  // Staged changes of others stay staged.
  const names = all.map(row => row.name);
  for (let attempt = 0; ; attempt += 1) {
    try {
      const staged = new Map();
      for (let i = 0; i < names.length; i += 500) {
        for (const row of list(git(['ls-files', '-s', '-z', '--', ...names.slice(i, i + 500)]))) {
          const [meta, name] = row.split('\t');
          staged.set(name, meta.split(' ').slice(0, 2).join(' '));
        }
      }
      const follow = all.filter(({ name, from: old }) => staged.get(name) === old).map(({ name, to: landed }) => [name, landed]);
      if (follow.length) git(['update-index', '--add', '-z', '--index-info'], { input: indexInfo(follow) });
      break;
    } catch (error) {
      if (attempt === 50 || !/index\.lock/u.test(error.message)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
  if (repo.rev('HEAD') !== to) git(['update-ref', '-m', 'follow v0.3', 'HEAD', to, from]);
  if (held.length) {
    console.error(`These files keep an open edit to lines that also changed in v0.3:\n${held.map(name => `  ${name}`).join('\n')}`);
  }
}

const SECRET = /\bsk-ant-[\w-]{24,}|\bgh[pousr]_[A-Za-z0-9]{36}\b|\bgithub_pat_\w{50,}|\bAKIA(?!\w*EXAMPLE)[0-9A-Z]{16}\b|\bxox[abpr]-[0-9A-Za-z-]{20,}|\bsk_live_[0-9A-Za-z]{20,}|\bsk-proj-[\w-]{40,}/u;
const KEY_BODY = /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:\\n|\n)?\+?[A-Za-z0-9+/=]{40,}/u;
const AI_AUTHOR = /^co-authored-by:.*\b(?:claude|anthropic|codex|openai|gpt|copilot|cursor|gemini)\b|generated with .*claude/imu;
const MIGRATION = /^(apps\/server\/prisma\/(?:(?:mysql|sqlite)\/)?migrations\/[^/]+)\//u;

function problems(repo, { base, tree, rows, message }) {
  const { git, root } = repo;
  const found = [];
  if (AI_AUTHOR.test(message)) found.push('The message names an AI as author. Remove that line.');
  for (const { name } of rows) if (/^\.project(?:\/|$)/u.test(name)) found.push(`${name}: .project is never landed`);

  if (!/^Migration-Consolidation: approved$/mu.test(message)) {
    const folders = [...new Set(rows.map(({ name }) => MIGRATION.exec(name)?.[1]).filter(Boolean))];
    if (folders.length) {
      const landed = [...versions(repo, base, folders).keys()].map(name => MIGRATION.exec(name)[1]);
      for (const folder of new Set(landed)) found.push(`${folder}: a landed migration does not change. Add a new one.`);
    }
  }

  let file = '';
  let added = '';
  const flush = () => {
    if (SECRET.test(added) || KEY_BODY.test(added)) found.push(`${file}: looks like a real key or token. In a test, build it from two strings.`);
    if (/^\+<{7} /mu.test(added) && /^\+>{7} /mu.test(added)) found.push(`${file}: has conflict markers`);
    added = '';
  };
  for (const line of git(['diff-tree', '-r', '-p', '-U0', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', base, tree]).split('\n')) {
    if (line.startsWith('+++ ')) { flush(); file = line.slice(6); } else if (line[0] === '+') added += line + '\n';
  }
  flush();

  // A new file that a landed file imports but that nobody named.
  const sources = rows.filter(row => row.to && /\.[cm]?[jt]sx?$/u.test(row.name));
  if (sources.length) {
    const landed = new Set(list(git(['ls-tree', '-r', '-z', '--name-only', tree])));
    const missing = new Map();
    const text = readBlobs(repo, sources.map(row => blobOf(row.to)));
    sources.forEach(({ name }, i) => {
      for (const [, specifier] of text[i].matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/gu)) {
        const target = posix.join(posix.dirname(name), specifier);
        const stem = target.replace(/\.([cm]?)jsx?$/u, '');
        const candidates = [target, ...[target, stem, `${target}/index`].flatMap(path =>
          ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.json'].map(extension => path + extension))];
        if (candidates.some(path => landed.has(path))) continue;
        const local = candidates.find(path => lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile());
        if (local) missing.set(local, name);
      }
    });
    if (missing.size) {
      const ignored = new Set(list(repo.raw(['check-ignore', '-z', '--stdin'],
        { input: inputPaths([...missing.keys()]), exits: [0, 1], literal: false }).stdout));
      for (const [path, importer] of missing) if (!ignored.has(path)) found.push(`${path}: imported by ${importer}, but not landed. Name it too.`);
    }
  }

  const manifests = rows.filter(row => row.to && /^(?:(?:apps|packages)\/.+\/)?package\.json$/u.test(row.name));
  if (manifests.length) {
    const lock = git(['show', `${tree}:pnpm-lock.yaml`], { exits: [0, 128] });
    for (const { name, from, to } of manifests) {
      const names = version => {
        const manifest = version ? JSON.parse(git(['cat-file', 'blob', blobOf(version)])) : {};
        return Object.keys({ ...manifest.dependencies, ...manifest.devDependencies, ...manifest.optionalDependencies });
      };
      const dir = posix.dirname(name).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
      const importer = new RegExp(`^  '?${dir}'?:(?: \\{\\})?\\n((?:    .*\\n|\\n(?=    ))*)`, 'mu').exec(lock)?.[1];
      const before = new Set(names(from));
      const fresh = names(to).filter(dependency => !before.has(dependency));
      if (!lock || (from && !fresh.length)) continue;
      if (importer === undefined) { if (/^(?:apps|packages(?:\/plugins)?)\/[^/]+\/package\.json$/u.test(name)) found.push(`${name}: pnpm-lock.yaml does not know this package. Run pnpm install --lockfile-only and land both.`); continue; }
      for (const dependency of fresh) {
        if (!importer.includes(`      ${dependency}:\n`) && !importer.includes(`      '${dependency}':\n`)) found.push(`${name}: ${dependency} is missing in pnpm-lock.yaml. Run pnpm install --lockfile-only and land both.`);
      }
    }
  }
  return found;
}

function readBlobs({ git }, blobs) {
  const out = git(['cat-file', '--batch'], { input: blobs.join('\n') + '\n', encoding: 'buffer' });
  let at = 0;
  return blobs.map(() => {
    const end = out.indexOf(10, at);
    const size = Number(out.toString('latin1', at, end).split(' ')[2]);
    at = end + size + 2;
    return out.toString('utf8', end + 1, end + 1 + size);
  });
}

function withLock(repo, run) {
  const scratch = mkdtempSync(join(tmpdir(), 'happier-land-'));
  const fd = openSync(join(repo.common, 'p03-commit-partial.lock'), 'a');
  try {
    // The kernel releases the lock when this process ends, however it ends.
    if (process.platform === 'linux') {
      const lock = spawnSync('flock', ['3'], { stdio: ['ignore', 'ignore', 'inherit', fd] });
      if (lock.status !== 0) throw new Error('Could not lock the checkout for landing');
    }
    return run(scratch);
  } finally {
    closeSync(fd);
    rmSync(scratch, { recursive: true, force: true });
  }
}

const fetchTip = repo => {
  repo.git(['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-auto-maintenance', 'origin', `+${BRANCH}:${ORIGIN}`]);
  return repo.rev(ORIGIN);
};
const follows = repo => repo.raw(['symbolic-ref', '--quiet', 'HEAD'], { exits: [0, 1] }).stdout.trim() === BRANCH;
const isAncestor = (repo, older, newer) => repo.raw(['merge-base', '--is-ancestor', older, newer], { exits: [0, 1] }).status === 0;
const startOf = (repo, name) => holdOf(repo, name)?.slice(0, 11) ?? repo.rev('HEAD').slice(0, 11);
const conflict = (repo, names) => new Error(`Lines you changed also changed in v0.3:\n${names.map(name =>
  `  ${name}   see: git diff ${startOf(repo, name)} origin/v0.3 -- ${name}`).join('\n')}\nPut both changes in the file, then land again with --merged <file> for each.`);

export function land({ cwd = process.cwd(), paths = [], patchFile, messageFile, merged = [], dry = false }) {
  const repo = openRepo(cwd);
  const { git, rev } = repo;
  const message = readFileSync(messageFile, 'utf8');
  if (!message.trim()) throw new Error('The message is empty');
  if (!paths.length === !patchFile) throw new Error(usage);
  for (const name of paths) {
    if (name.startsWith('/') || posix.normalize(name) !== name || name.startsWith('../')) throw new Error(`${name}: name files from the top of the repository`);
    if (lstatSync(join(repo.root, name), { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${name}: name the files, not the folder`);
  }
  return withLock(repo, scratch => {
    let base = repo.raw(['rev-parse', '--verify', '--quiet', ORIGIN], { exits: [0, 1] }).stdout.trim() || fetchTip(repo);
    for (;;) {
      const head = rev('HEAD');
      if (!isAncestor(repo, head, base)) {
        const fetched = fetchTip(repo);
        if (fetched === base) throw new Error(`This checkout has commits that are not on origin (${head.slice(0, 11)}). Land files, not local commits.`);
        base = fetched;
        continue;
      }
      const index = join(scratch, 'land');
      git(['read-tree', base], { index });
      if (patchFile) {
        try { git(['apply', '--cached', '--3way', '--whitespace=nowarn', '--', patchFile], { index }); }
        catch (error) { throw new Error(`The patch does not fit the newest v0.3 (${base.slice(0, 11)}):\n${error.message}`); }
      } else {
        const here = drafts(repo, paths, scratch);
        const [start, landed] = [head, base].map(tree => versions(repo, tree, paths));
        const conflicts = [];
        const next = paths.map(name => {
          const hold = holdOf(repo, name);
          const old = hold ? versions(repo, hold, [name]).get(name) : start.get(name);
          const version = merged.includes(name) ? here.get(name) : combine(repo, here.get(name), old, landed.get(name));
          if (version === false) conflicts.push(name);
          else if (!version && !old && !landed.get(name)) throw new Error(`${name}: no such file`);
          return [name, version];
        });
        if (conflicts.length) throw conflict(repo, conflicts);
        git(['update-index', '--add', '-z', '--index-info'], { index, input: indexInfo(next) });
      }
      const tree = git(['write-tree'], { index }).trim();
      const rows = changes(repo, base, tree);
      if (!rows.length) throw new Error('Nothing to land: v0.3 already has this');
      if (patchFile) {
        const undone = rows.filter(row => {
          const hold = !merged.includes(row.name) && holdOf(repo, row.name);
          const old = hold && versions(repo, hold, [row.name]).get(row.name);
          return hold && old !== row.from && !(row.to && row.from && old && contains(repo, row.to, old, row.from));
        });
        if (undone.length) throw conflict(repo, undone.map(row => row.name));
      }
      const found = problems(repo, { base, tree, rows, message });
      if (found.length) throw new Error(`Not landed:\n${found.map(line => `  ${line}`).join('\n')}`);
      const commit = git(['commit-tree', tree, '-p', base, '-F', resolve(messageFile)]).trim();
      if (dry) return commit;
      try { git(['push', '--quiet', '--no-follow-tags', 'origin', `${commit}:${BRANCH}`]); }
      catch (error) {
        const tip = fetchTip(repo);
        if (tip === base) throw error;
        // Somebody landed from another checkout first. Merge with that, too.
        if (tip !== commit) { base = tip; continue; }
      }
      git(['update-ref', ORIGIN, commit]);
      console.error(`Landed ${commit.slice(0, 11)}: ${rows.length} file(s)`);
      if (follows(repo)) advance(repo, commit, scratch, merged.filter(name => paths.includes(name)));
      return commit;
    }
  });
}

/** Brings a checkout of v0.3 to the newest landed version. */
export function catchUp(cwd = process.cwd()) {
  const repo = openRepo(cwd);
  if (!follows(repo)) throw new Error('Only a checkout of v0.3 can follow origin');
  return withLock(repo, scratch => {
    const head = repo.rev('HEAD');
    const tip = fetchTip(repo);
    if (!isAncestor(repo, head, tip)) throw new Error(`This checkout has commits that are not on origin (${head.slice(0, 11)})`);
    advance(repo, tip, scratch);
    return head !== tip;
  });
}

/** For the old writer of generated files, which moves HEAD itself. Goes with it. */
export function reconcileExactTreeCheckout({ repo: cwd, commit }) {
  const repo = openRepo(cwd);
  withLock(repo, scratch => {
    if (repo.rev('HEAD') === commit) advance(repo, commit, scratch, [], repo.rev(`${commit}^`));
  });
}

// Other clones people work in follow in the background: `git config --add happier.peerCheckout <folder>`.
export function updatePeerCheckouts(cwd) {
  const repo = openRepo(cwd);
  for (const peer of repo.raw(['config', '--local', '--get-all', 'happier.peerCheckout'], { exits: [0, 1] }).stdout.split('\n').filter(Boolean)) {
    const log = openSync(join(repo.common, 'peer-checkout.log'), 'w');
    spawn(process.execPath, [fileURLToPath(import.meta.url), '--catch-up'], { cwd: peer, detached: true, stdio: ['ignore', log, log] }).unref();
    closeSync(log);
  }
}

function kickChecks(cwd) {
  const repo = openRepo(cwd);
  const checks = join(repo.root, 'scripts/workspaces/commitPackageTypecheck.mjs');
  if (!existsSync(checks) || repo.raw(['config', '--local', '--bool', 'happier.rolling'], { exits: [0, 1] }).stdout.trim() === 'false') return;
  spawnSync(process.execPath, [checks, '--kick'], { cwd: repo.root, stdio: ['ignore', 2, 'inherit'] });
}

function main(args) {
  if (args.length === 1 && args[0] === '--catch-up') {
    if (catchUp()) kickChecks(process.cwd());
    return;
  }
  const options = { paths: [], merged: [] };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--message-file') options.messageFile = resolve(args[++i]);
    else if (arg === '--patch-file') options.patchFile = resolve(args[++i]);
    else if (arg === '--merged') options.merged.push(args[++i]);
    else if (arg === '--dry-run' || arg === '--dry') options.dry = true;
    else if (arg === '--queue-first') continue; // Written in many notes. There is no queue any more.
    else if (arg === '--base') i += 1; // The merge finds the base itself.
    else if (arg === '--') { options.paths = args.slice(i + 1); break; } else throw new Error(usage);
  }
  if (!options.messageFile) throw new Error(usage);
  console.log(land(options));
  if (!options.dry) { updatePeerCheckouts(process.cwd()); kickChecks(process.cwd()); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
