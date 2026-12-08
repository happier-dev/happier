import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { removeOwnedDirectorySync } from '../../apps/stack/scripts/utils/fs/fs.mjs';

// Storage audit owner ruling, 2026-12-05: retain generated evidence for 48 hours.
export const EVIDENCE_RETENTION_MS = 48 * 60 * 60 * 1000;

function entries(path) {
  try { return readdirSync(path, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

function isRetainedRunEntry(name) {
  return /^(\.codex|\.claude|sessions?|transcripts?|PG_VERSION|CURRENT|MANIFEST-\d+)$/i.test(name)
    || /\.(?:jsonl|sqlite[23]?|db|ldb)(?:-(?:wal|shm|journal))?$/i.test(name)
    || /(?:session|transcript|agent|provider|codex|claude).*\.log(?:\.\d+)?$/i.test(name);
}

function isExpiredTree(path, cutoff) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat || stat.mtimeMs >= cutoff) return false;
  if (!stat.isDirectory() || stat.isSymbolicLink()) return true;
  return entries(path).every(entry => !isRetainedRunEntry(entry.name) && isExpiredTree(join(path, entry.name), cutoff));
}

/** Run roots are produced by the heartbeat writer or createRunDirs. A nested
 * recent write or protected state keeps a capture; symlink targets are never visited. */
export function sweepE2eRunLogs(root, { now = Date.now(), dryRun = false } = {}) {
  const removed = [];
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return { removed };
  const cutoff = now - EVIDENCE_RETENTION_MS;
  for (const entry of entries(root)) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || isRetainedRunEntry(entry.name)) continue;
    const path = join(root, entry.name);
    if (!isExpiredTree(path, cutoff)) continue;
    if (!dryRun) removeOwnedDirectorySync(path);
    removed.push(path);
  }
  return { removed };
}

function isPreservedScratchName(name) {
  return /\.md$/i.test(name) || /^(BOARD|TRACKING)/i.test(name)
    || /^(briefs|lanes|reports|parked|\.git)$/i.test(name)
    || /session|transcript/i.test(name)
    || /^worktree-archive-/i.test(name);
}

// Scratch also holds source, lane records, fixture state and databases. Only
// known generated media, profiles and diagnostic logs enter automatic removal.
const generatedScratchArtifact = /\.(png|jpe?g|webp|gif|mp4|webm|cpuprofile|heapprofile|heapsnapshot)$/i;
const generatedDiagnosticLog = /(?:vitest|playwright|typecheck|stdout|stderr|benchmark|\.red|\.green).*\.log$/i;

export function sweepProjectScratch(root, { now = Date.now(), dryRun = false } = {}) {
  const removed = [];
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return { removed };
  const cutoff = now - EVIDENCE_RETENTION_MS;
  function visit(directory) {
    const children = entries(directory);
    // Never enter a worktree, package source tree or PostgreSQL data directory.
    if (children.some(entry => ['.git', 'package.json', 'PG_VERSION'].includes(entry.name))) return;
    for (const entry of children) {
      if (isPreservedScratchName(entry.name) || entry.isSymbolicLink()) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(path);
      } else if (entry.isFile() && (generatedScratchArtifact.test(entry.name) || generatedDiagnosticLog.test(entry.name))) {
        const stat = lstatSync(path, { throwIfNoEntry: false });
        if (!stat?.isFile() || stat.mtimeMs >= cutoff) continue;
        if (!dryRun) rmSync(path, { force: true });
        removed.push(path);
      }
    }
  }
  if (!isPreservedScratchName(basename(root))) visit(root);
  return { removed };
}

function main(argv) {
  const kind = argv.find(arg => arg.startsWith('--kind='))?.slice('--kind='.length);
  const repo = resolve(argv.find(arg => arg.startsWith('--repo='))?.slice('--repo='.length) || '.');
  if (!['e2e', 'scratch'].includes(kind) || argv.some(arg => !['--apply', '--dry-run'].includes(arg)
    && !arg.startsWith('--kind=') && !arg.startsWith('--repo='))
    || argv.includes('--apply') && argv.includes('--dry-run')) {
    throw new Error('Usage: node scripts/testing/evidenceRetention.mjs --kind=e2e|scratch [--repo=<checkout>] --dry-run|--apply');
  }
  const dryRun = !argv.includes('--apply');
  const root = join(repo, '.project', ...(kind === 'e2e' ? ['logs', 'e2e'] : ['tmp']));
  // An absent evidence root is a no-op; this command never creates one.
  const result = kind === 'e2e' ? sweepE2eRunLogs(root, { dryRun }) : sweepProjectScratch(root, { dryRun });
  console.log(JSON.stringify({ kind, root, dryRun, retentionHours: 48, ...result }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv.slice(2));
