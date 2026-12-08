#!/usr/bin/env node
import { computeSourceOverlayPaths } from './build/source_overlay.mjs';
import { resolve } from 'node:path';

const usage = `hstack overlay compute --paths-from <lane-report> [<lane-report> ...] [--json]

Reports declare tracked hunks in fenced diff/patch blocks or linked .patch files.
List untracked files as backtick bullets under "## Overlay paths".
Every tracked working hunk must appear in the supplied HEAD-based patches.
Prints a comma-separated --overlay value; --json prints { revision, paths }.`;

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) return console.log(usage);
  if (args.shift() !== 'compute') throw new Error(usage);
  const reports = [];
  let readingPaths = false;
  let json = false;
  for (const arg of args) {
    if (arg === '--json') { json = true; readingPaths = false; }
    else if (arg === '--paths-from') readingPaths = true;
    else if (arg.startsWith('--paths-from=')) { reports.push(arg.slice('--paths-from='.length)); readingPaths = true; }
    else if (readingPaths && !arg.startsWith('-')) reports.push(arg);
    else throw new Error(`Unknown overlay argument: ${arg}\n${usage}`);
  }
  if (!reports.length || reports.some(report => !report)) throw new Error(usage);
  const cwd = process.env.HAPPIER_STACK_INVOKED_CWD || process.cwd();
  const result = await computeSourceOverlayPaths({ repoDir: cwd, reports: reports.map(report => resolve(cwd, report)) });
  console.log(json ? JSON.stringify(result) : result.paths.join(','));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
