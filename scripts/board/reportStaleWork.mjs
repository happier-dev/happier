import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BOARD_PATH, listReportSurfaces, postBoardEntry } from './postBoardEntry.mjs';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const dayMs = 24 * 60 * 60 * 1000;

export async function readStaleWork(repo, now) {
  const gitPaths = (...args) => execFileSync('git', ['--no-optional-locks', ...args], { cwd: repo })
    .toString().split('\0').filter(Boolean);
  const dirty = new Set([
    ...gitPaths('diff', '--name-only', '-z', 'HEAD', '--'),
    ...gitPaths('ls-files', '--others', '--exclude-standard', '-z'),
  ]);
  const { reports } = await listReportSurfaces(repo);
  for (const report of reports) {
    const content = await fs.readFile(report, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    for (const match of content.matchAll(/`([^`\r\n]+)`|[^\s`()[\]<>|:,"']+/gu)) {
      dirty.delete((match[1] ?? match[0]).replace(/^\.\//u, ''));
    }
  }

  const rows = [];
  for (const file of [...dirty].sort()) {
    // lstat keeps the report about the checkout entry, even for an untracked symlink.
    const stat = await fs.lstat(path.join(repo, file)).catch(error => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    });
    if ((stat?.isFile() || stat?.isSymbolicLink()) && stat.mtimeMs < now.getTime() - dayMs) {
      rows.push({ path: file, modifiedAt: stat.mtime.toISOString() });
    }
  }
  return rows;
}

export async function postStaleWorkReport({ repo = repoRoot, board = path.join(repo, BOARD_PATH), now = new Date() } = {}) {
  const rows = await readStaleWork(repo, now);
  if (!rows.length) return;
  const stamp = now.toISOString();
  const day = stamp.slice(0, 10);
  const report = `.project/tmp/stale-work/${day}.json`;
  const dir = path.join(repo, path.dirname(report));
  await fs.mkdir(dir, { recursive: true });
  const scratch = await fs.mkdtemp(path.join(dir, 'post-'));
  try {
    const snapshot = path.join(scratch, 'report.json');
    await fs.writeFile(snapshot, JSON.stringify(rows, null, 2) + '\n');
    // Keep the first snapshot for this date so a repeated run cannot change the linked report.
    await fs.link(snapshot, path.join(repo, report)).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    const entry = path.join(scratch, 'entry.md');
    const heading = stamp.slice(0, 16).replace('T', ' ');
    await fs.writeFile(entry, `### ${heading} UTC — SYSTEMIC-SWEEP-1203 → P03 ORCH, Systemic — CLAIM — FYI — Unclaimed work older than 24 hours\n\nRead-only inventory of tracked and untracked paths by modification time. Full list: \`${report}\`.\n`);
    await postBoardEntry(board, entry, { repo, oncePerUtcDay: true });
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const preview = process.argv[2] === '--preview';
  if (process.argv.length > (preview ? 3 : 2)) throw new Error('Usage: node scripts/board/reportStaleWork.mjs [--preview]');
  if (preview) console.log(JSON.stringify(await readStaleWork(repoRoot, new Date()), null, 2));
  else await postStaleWorkReport();
}
