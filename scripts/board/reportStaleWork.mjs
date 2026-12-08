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
  for (const ignored of gitPaths('ls-files', '--cached', '--ignored', '--exclude-standard', '-z')) dirty.delete(ignored);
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
    if (file.startsWith('.happier-stack/cache/') || file.split('/').includes('.cache')) continue;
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

function reportSnapshot(rows, now) {
  const packageFor = file => /^(?:apps\/[^/]+|packages\/(?:plugins\/)?[^/]+)(?=\/)/u.exec(file)?.[0]
    ?? (file.includes('/') ? file.split('/')[0] : '(root)');
  const groups = Object.entries(Object.groupBy(rows, row => packageFor(row.path)))
    .map(([packageName, files]) => ({
      package: packageName,
      count: files.length,
      oldestHours: Math.floor((now.getTime() - Math.min(...files.map(row => Date.parse(row.modifiedAt)))) / (60 * 60 * 1000)),
    }))
    .sort((a, b) => b.count - a.count || a.package.localeCompare(b.package));
  const oldestSourcePaths = rows.filter(row => /\.(?:[cm]?[jt]sx?|css|scss|sql|prisma|go|rs|py|sh|mjs)$/iu.test(row.path))
    .sort((a, b) => a.modifiedAt.localeCompare(b.modifiedAt) || a.path.localeCompare(b.path))
    .slice(0, 10).map(row => row.path);
  return { checkedAt: now.toISOString(), groups, oldestSourcePaths, files: rows };
}

export async function postStaleWorkReport({ repo = repoRoot, board = path.join(repo, BOARD_PATH), now = new Date() } = {}) {
  const rows = await readStaleWork(repo, now);
  if (!rows.length) return;
  const reportData = reportSnapshot(rows, now);
  const stamp = reportData.checkedAt;
  const day = stamp.slice(0, 10);
  const report = `.project/tmp/stale-work/${day}.json`;
  const dir = path.join(repo, path.dirname(report));
  await fs.mkdir(dir, { recursive: true });
  const scratch = await fs.mkdtemp(path.join(dir, 'post-'));
  try {
    const snapshot = path.join(scratch, 'report.json');
    await fs.writeFile(snapshot, JSON.stringify(reportData, null, 2) + '\n');
    // Keep the first snapshot for this date so a repeated run cannot change the linked report.
    await fs.link(snapshot, path.join(repo, report)).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    const entry = path.join(scratch, 'entry.md');
    const heading = stamp.slice(0, 16).replace('T', ' ');
    const counts = reportData.groups.map(group => `- \`${group.package}\` · ${group.count} paths · oldest ${group.oldestHours}h`);
    const examples = reportData.oldestSourcePaths.map(file => `- \`${JSON.stringify(file)}\``);
    await fs.writeFile(entry, [
      `### ${heading} UTC — SYSTEMIC-SWEEP-1203 → P03 ORCH, Systemic — CLAIM — FYI — Unclaimed work older than 24 hours`,
      '',
      `${rows.length} paths. Read-only inventory at \`${report}\`.`,
      '',
      ...counts,
      '',
      'Oldest source paths',
      ...examples,
      '',
    ].join('\n'));
    await postBoardEntry(board, entry, { repo, oncePerUtcDay: true });
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const preview = process.argv[2] === '--preview';
  if (process.argv.length > (preview ? 3 : 2)) throw new Error('Usage: node scripts/board/reportStaleWork.mjs [--preview]');
  if (preview) {
    const now = new Date();
    console.log(JSON.stringify(reportSnapshot(await readStaleWork(repoRoot, now), now), null, 2));
  }
  else await postStaleWorkReport();
}
