// Commit check: when a packet changes a dependency input (a package.json, the lockfile, pnpm-workspace.yaml, .npmrc,
// patches/, .pnpmfile.cjs), the candidate's lockfile must satisfy its manifests by pnpm's own frozen check (overrides,
// patch hashes, multi-document lockfiles), run on the candidate's Git objects only (no install). The check is
// offline unless pnpm needs to refill registry metadata. Only newly introduced drift refuses the packet.
// pnpm can silently ignore a missing importer manifest, so verify it from the same Git tree.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isPublicRuntimeImportDiagnostic } from '../../apps/stack/scripts/utils/proc/runtimeImportProbe.mjs';

export const DEPENDENCY_INPUT = /(^|\/)package\.json$|^pnpm-lock\.yaml$|^pnpm-workspace\.yaml$|(^|\/)\.npmrc$|^patches\/|^\.pnpmfile\.cjs$/;
const DRIFT = ['ERR_PNPM_OUTDATED_LOCKFILE', 'ERR_PNPM_LOCKFILE_CONFIG_MISMATCH', 'ERR_PNPM_PATCH'];

// pnpm 9 may write several YAML documents; read every importers map.
function lockfileImporters(lock) {
  const dirs = new Set();
  if (!lock) return dirs;
  for (const section of lock.matchAll(/^importers:\n([\s\S]*?)(?=^\S|(?![\s\S]))/gmu))
    for (const key of section[1].matchAll(/^ {2}(\S[^:\n]*):\s*$/gmu)) dirs.add(key[1].replace(/^['"]|['"]$/gu, ''));
  return dirs;
}

function untrackedImporters(git, rev) {
  if (!git(['ls-tree', '--name-only', rev, '--', 'pnpm-lock.yaml']).trim()) return [];
  const importers = [...lockfileImporters(git(['show', `${rev}:pnpm-lock.yaml`]))];
  if (!importers.length) return [];
  const packagePath = dir => dir === '.' ? 'package.json' : `${dir}/package.json`;
  const paths = importers.map(packagePath);
  const candidates = paths.filter(path => !path.startsWith('/') && !path.split('/').some(part => part === '..' || part === '.'));
  const tracked = new Set(candidates.length
    ? git(['--literal-pathspecs', 'ls-tree', '--name-only', '-z', rev, '--', ...candidates]).split('\0') : []);
  return importers.filter(dir => !tracked.has(packagePath(dir)));
}

function frozen(repo, rev, scratchRoot = tmpdir()) {
  const git = (...args) => execFileSync('git', args, { cwd: repo, maxBuffer: 2 ** 31 });
  const files = git('ls-tree', '-r', '--name-only', '-z', rev).toString().split('\0')
    .filter(path => path && DEPENDENCY_INPUT.test(path) && !`/${path}`.includes('/node_modules/'));
  if (!files.includes('pnpm-lock.yaml')) return { status: 'no-lockfile' };
  const dir = mkdtempSync(join(scratchRoot, 'happier-commit-lockfile-'));
  try {
    execFileSync('tar', ['-x', '-C', dir], { input: git('archive', '--format=tar', rev, '--', ...files), maxBuffer: 2 ** 31 });
    const args = ['install', '--frozen-lockfile', '--lockfile-only', '--ignore-scripts'];
    const check = extra => spawnSync('pnpm', [...args, ...extra],
      { cwd: dir, encoding: 'utf8', env: { ...process.env, CI: '1' }, maxBuffer: 1 << 28 });
    let run = check(['--offline']);
    const offlineDiagnostic = `${run.stdout}${run.stderr}`;
    if (!run.error && run.status !== 0 && /\bERR_PNPM_NO_OFFLINE_META\b/u.test(offlineDiagnostic)
      && !DRIFT.some(code => offlineDiagnostic.includes(code))) {
      const refill = check([]);
      run = refill.status === 0 ? check(['--offline']) : refill;
    }
    if (run.error?.code === 'ENOENT') return { status: 'unavailable', detail: 'pnpm not on PATH' };
    if (run.error) throw run.error;
    if (run.status === 0) return { status: 'ok' };
    const out = `${run.stdout}${run.stderr}`.replaceAll(dir, '<candidate>');
    // pnpm's reason block: the error code, then '* in importers[...]' and its wrapped '* N dependencies ...' lines.
    const lines = [];
    let keep = false;
    for (const raw of out.split('\n')) {
      const line = raw.trim();
      if (line.includes('ERR_PNPM') || line.startsWith('* ')) { lines.push(line); keep = line.startsWith('* '); }
      else if (keep && line && !line.startsWith('help:')) lines[lines.length - 1] += ` ${line}`;
      else keep = false;
    }
    const detail = lines.slice(0, 8).join('; ') || out.trim().slice(-300);
    return { status: DRIFT.some(code => out.includes(code)) ? 'drift' : 'unavailable', detail };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function changedCommitDependencyInputs({ repo, base, tree }) {
  return execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', base, tree],
    { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(path => DEPENDENCY_INPUT.test(path));
}

function hasHeaderlessSectionInMultiFilePatch(patch) {
  let gitSections = 0;
  let plainSections = 0;
  let awaitingFileHeader = false;
  let gitSectionHasNoContent = false;
  let oldLines = 0;
  let newLines = 0;
  const lines = patch.split('\n');
  for (const [index, line] of lines.entries()) {
    // Inside a hunk, removed and added lines can look like file headers.
    if (oldLines || newLines) {
      if (line.startsWith(' ') || line.startsWith('-')) oldLines--;
      if (line.startsWith(' ') || line.startsWith('+')) newLines--;
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/u.exec(line);
    if (hunk) {
      oldLines = Number(hunk[1] ?? 1);
      newLines = Number(hunk[2] ?? 1);
    } else if (line.startsWith('diff --git ')) {
      gitSections++;
      awaitingFileHeader = true;
      gitSectionHasNoContent = false;
    } else if (awaitingFileHeader && /^(?:new mode |rename to |copy to )/u.test(line)) {
      gitSectionHasNoContent = true;
    } else if (awaitingFileHeader && line.startsWith('index ')) {
      gitSectionHasNoContent = false;
    } else if (line.startsWith('--- ') && lines[index + 1]?.startsWith('+++ ')) {
      if (!awaitingFileHeader || gitSectionHasNoContent) plainSections++;
      awaitingFileHeader = false;
    }
  }
  return plainSections > 0 && gitSections + plainSections > 1;
}

/** Report newly introduced lockfile drift, or check the whole tree when no base is supplied. */
export function commitLockfile({ repo, base, tree, scratchRoot }) {
  const changedInputs = base ? changedCommitDependencyInputs({ repo, base, tree }) : [];
  if (base && !changedInputs.length) {
    return { findings: [], note: 'the packet changes no dependency input' };
  }
  const git = args => execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 });
  const patchInputs = changedInputs.filter(path => path.startsWith('patches/') && path.endsWith('.patch'));
  if (patchInputs.length) {
    const trackedPatches = git(['--literal-pathspecs', 'ls-tree', '-r', '--name-only', '-z', tree, '--', ...patchInputs]);
    const findings = trackedPatches.split('\0').filter(path => path && hasHeaderlessSectionInMultiFilePatch(
      git(['show', `${tree}:${path}`]),
    )).map(path => `${path}: every section of a multi-file pnpm patch requires a diff --git header`);
    if (findings.length) return { findings, note: '' };
  }
  const untracked = untrackedImporters(git, tree);
  if (untracked.length) {
    const inherited = new Set(base ? untrackedImporters(git, base) : []);
    const findings = untracked.filter(dir => !inherited.has(dir)).map(dir => {
      const label = isPublicRuntimeImportDiagnostic(dir) && /^[\w@./*+ {},$>-]+$/u.test(dir) ? dir : '[redacted import]';
      return `lockfile importer without a tracked package.json: ${label}`;
    });
    if (findings.length) return { findings, note: '' };
  }
  const candidate = frozen(repo, tree, scratchRoot);
  if (candidate.status === 'ok') return { findings: [], note: 'the candidate passes pnpm’s frozen check' };
  if (candidate.status === 'no-lockfile') {
    if (!base) return { findings: ['missing pnpm-lock.yaml'], note: '' };
    if (git(['ls-tree', '--name-only', base, '--', 'pnpm-lock.yaml']).trim()) {
      return { findings: ['candidate removed pnpm-lock.yaml'], note: '' };
    }
    return { findings: [], note: 'this checkout uses no pnpm lockfile' };
  }
  if (candidate.status === 'unavailable') throw new Error(`candidate frozen check unavailable: ${candidate.detail}`);
  if (base) {
    const previous = frozen(repo, base, scratchRoot);
    if (previous.status === 'unavailable') throw new Error(`base frozen check unavailable: ${previous.detail}`);
    if (previous.status === 'drift') return { findings: [], note: `frozen check fails at the base too (pre-existing, not refused): ${candidate.detail}` };
  }
  return { findings: [`lockfile out of date with the candidate's manifests: ${candidate.detail}`], note: '' };
}
