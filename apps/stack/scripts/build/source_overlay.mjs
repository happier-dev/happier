import { spawn } from 'node:child_process';
import { lstat, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

/** Shared normalization for declared source overlays and report-derived overlays. */
export function parseSourceOverlayPaths(value) {
  const entries = (Array.isArray(value) ? value : String(value ?? '').split(/[,\n]/))
    .map(entry => String(entry).trim().replaceAll('\\', '/').replace(/\/+$/, '')).filter(Boolean);
  for (const entry of entries) {
    if (isAbsolute(entry) || /^[A-Za-z]:/.test(entry) || entry.split('/').some(part => part === '..' || part === '.' || !part)) {
      throw new Error(`[source-revision] overlay paths must be repository-relative: ${entry}`);
    }
  }
  return [...new Set(entries)].sort();
}

async function git(repoDir, args, { env = process.env, input } = {}) {
  const child = spawn('git', ['-C', repoDir, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const stdout = [];
  const stderr = [];
  child.stdout.on('data', chunk => stdout.push(chunk));
  child.stderr.on('data', chunk => stderr.push(chunk));
  const completed = new Promise((accept, reject) => {
    child.once('error', reject);
    child.once('close', code => code === 0 ? accept(Buffer.concat(stdout).toString('utf8'))
      : reject(new Error(Buffer.concat(stderr).toString('utf8').trim())));
  });
  child.stdin.on('error', error => { if (error.code !== 'EPIPE') child.destroy(error); });
  child.stdin.end(input);
  return await completed;
}

// Let Git parse and validate patches. Compare its context-free hunks by their
// HEAD coordinates and contents; new coordinates vary when lanes share a file.
function hunkSignatures(diff) {
  const matches = [...diff.matchAll(/^@@ (-\d+(?:,\d+)?) \+\d+(?:,\d+)? @@[^\n]*\n/gm)];
  if (!matches.length) return diff ? [diff] : [];
  const modes = diff.split('\n').filter(line => /^(old mode|new mode|new file mode|deleted file mode) /.test(line));
  return [...(modes.length ? [modes.join('\n')] : []), ...matches.map((match, index) =>
    `${match[1]}\n${diff.slice(match.index + match[0].length, matches[index + 1]?.index ?? diff.length)}`)];
}

async function readReport(reportPath) {
  const text = await readFile(reportPath, 'utf8');
  const patches = [...text.matchAll(/^```(?:diff|patch)[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gm)].map(match => match[1]);
  const prose = text.replace(/^```[^\r\n]*\r?\n[\s\S]*?^```[ \t]*$/gm, '');
  for (const match of prose.matchAll(/\[[^\]\n]*\]\((?:<([^>\n]+\.patch)>|([^()\n]+\.patch))\)/g)) {
    patches.push(await readFile(resolve(dirname(reportPath), match[1] ?? match[2]), 'utf8'));
  }
  const paths = [];
  let inPaths = false;
  for (const line of prose.split(/\r?\n/)) {
    if (/^#{1,2} /.test(line)) inPaths = /^## Overlay paths\s*$/i.test(line);
    const match = inPaths && /^\s*[-*] `([^`]+)`\s*$/.exec(line);
    if (match) paths.push(match[1]);
  }
  if (!patches.length && !paths.length) {
    throw new Error(`[source_overlay_report_empty] ${reportPath}: add fenced diff/patch evidence, a linked .patch, or an Overlay paths section`);
  }
  return { patches, paths: parseSourceOverlayPaths(paths) };
}

/** Compute complete-file overlays only when every current HEAD hunk is owned
 * by the supplied lane reports. The private index never changes the checkout
 * or shared index. Reports' patches must apply to the observed HEAD. */
export async function computeSourceOverlayPaths({ repoDir, reports }) {
  repoDir = (await git(repoDir, ['rev-parse', '--show-toplevel'])).trim();
  const revision = (await git(repoDir, ['rev-parse', '--verify', 'HEAD'])).trim();
  const declared = new Map();
  const paths = new Set();
  const scratch = await mkdtemp(join(tmpdir(), 'hstack-overlay-'));
  const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') };
  const diffArgs = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--binary', '--full-index', '-U0'];
  try {
    for (const report of reports) {
      const evidence = await readReport(report);
      for (const path of evidence.paths) paths.add(path);
      for (const patch of evidence.patches) {
        await git(repoDir, ['read-tree', revision], { env });
        try {
          await git(repoDir, ['apply', '--cached', '--unidiff-zero', '--whitespace=nowarn', '-'], { env, input: patch });
        } catch (error) {
          throw new Error(`[source_overlay_patch_stale] ${report}: patch does not apply to HEAD ${revision}; refresh the lane evidence. ${error.message}`);
        }
        const changed = (await git(repoDir, ['diff', '--cached', '--no-renames', '--name-only', '-z', revision], { env })).split('\0').filter(Boolean);
        for (const path of parseSourceOverlayPaths(changed)) {
          paths.add(path);
          const signatures = declared.get(path) ?? new Set();
          const diff = await git(repoDir, ['diff', '--cached', ...diffArgs, revision, '--', `:(literal)${path}`], { env });
          for (const signature of hunkSignatures(diff)) signatures.add(signature);
          declared.set(path, signatures);
        }
      }
    }
    const overlay = [];
    for (const path of [...paths].sort()) {
      const info = await lstat(join(repoDir, path)).catch(error => {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
        throw error;
      });
      if (info?.isDirectory()) throw new Error(`[source_overlay_invalid_path] ${path}: declare individual files, not a directory`);
      const tracked = (await git(repoDir, ['ls-tree', '-z', '--name-only', revision, '--', path])).split('\0').includes(path);
      if (!tracked) {
        if (!info) throw new Error(`[source_overlay_invalid_path] ${path}: absent from HEAD and the checkout`);
        overlay.push(path);
        continue;
      }
      const diff = await git(repoDir, ['diff', ...diffArgs, revision, '--', `:(literal)${path}`]);
      if (hunkSignatures(diff).some(signature => !declared.get(path)?.has(signature))) {
        throw new Error(`[source_overlay_foreign_hunks] ${path}: a current HEAD hunk is not listed by the lane reports; commit or separate the foreign hunk before overlaying this file`);
      }
      if (diff) overlay.push(path);
    }
    return { revision, paths: overlay };
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(error => {
      console.error(`[overlay] Could not remove temporary index ${scratch}: ${error.message}`);
    });
  }
}
