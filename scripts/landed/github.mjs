#!/usr/bin/env node
// Hands the results of finished GitHub test runs to the check of what landed, which takes the green files off its list.
//   node scripts/landed/github.mjs DIR RUN...      DIR is the folder the check writes to; needs `gh`, signed in
// Vitest's lines only: a file counts when the log names it as finished, so a job that was cut off gives what it got to.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';

const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8', maxBuffer: 2 ** 30, stdio: ['ignore', 'pipe', 'inherit'] });

/** The files a job's log names as finished. `packages` has the folder of each package by its name: some jobs run several. */
export function resultsOf(log, packages) {
  const [green, red] = [new Set(), new Set()];
  let folder;
  for (const raw of log.split('\n')) {
    const line = raw.replace(/\u001b\[[\d;]*m/gu, '').replace(/^\S+Z /u, '');
    const start = /RUN\s+v[\d.]+\S*\s+\/home\/runner\/work\/([^/\s]+)\/\1\/?(\S*)/u.exec(line);
    if (start) { folder = start[2]; continue; }
    const found = /^\s*(✓|❯|✗|×|FAIL)\s+(?:\|[^|]*\|\s+)?(?:(@\S+)\s+)?(\S+\.(?:test|spec)\.[cm]?[jt]sx?)(?: \(\d+ tests?|\s|$)/u.exec(line);
    if (!found || found[1] !== 'FAIL' && !/ \(\d+ tests?/u.test(line)) continue;
    const base = found[2] ? packages.get(found[2]) : folder;
    if (base !== undefined) (found[1] === '✓' ? green : red).add(posix.join(base, found[3]));
  }
  return { green: [...green].filter(file => !red.has(file)), red: [...red] };
}

function main([folder, ...runs]) {
  const repo = run('gh', 'repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner').trim();
  const target = join(folder, 'landed-github.json');
  const all = existsSync(target) ? JSON.parse(readFileSync(target, 'utf8')) : [];
  for (const id of runs) {
    const sha = run('gh', 'api', `repos/${repo}/actions/runs/${id}`, '--jq', '.head_sha').trim();
    const manifests = run('git', 'ls-tree', '-r', '--name-only', sha, 'apps', 'packages').split('\n').filter(path => /^(?:apps|packages(?:\/plugins)?)\/[^/]+\/package\.json$/u.test(path));
    const packages = new Map(manifests.map(path => [JSON.parse(run('git', 'show', `${sha}:${path}`)).name, dirname(path)]));
    const jobs = run('gh', 'api', '--paginate', `repos/${repo}/actions/runs/${id}/jobs?per_page=100`, '--jq', '.jobs[] | select(.status == "completed" and .conclusion != "skipped") | .id').split('\n').filter(Boolean);
    const results = jobs.map(job => resultsOf(run('gh', 'api', `repos/${repo}/actions/jobs/${job}/logs`), packages));
    const red = [...new Set(results.flatMap(one => one.red))];
    const green = [...new Set(results.flatMap(one => one.green))].filter(file => !red.includes(file));
    all.push([sha, { green, red }]);
    console.log(`${id} at ${sha.slice(0, 11)}: ${green.length} green, ${red.length} red`);
  }
  writeFileSync(`${target}.new`, JSON.stringify(all));
  renameSync(`${target}.new`, target);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
