#!/usr/bin/env node
// Hands the results of finished GitHub test runs to the check of what landed, which takes the green files off its list.
//   node scripts/landed/github.mjs DIR RUN...      DIR is the folder the check writes to; needs `gh`, signed in
// Vitest's lines only: a file counts when the log names it as finished, so a job that was cut off gives what it got to.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run = async (command, ...args) => (await promisify(execFile)(command, args, { maxBuffer: 2 ** 30 })).stdout;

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
    // With more in the brackets some cases were skipped. Such a file waits for the check's own run, which knows them by name.
    if (found[1] === '✓' && !/ \(\d+ tests?\)/u.test(line)) continue;
    const base = found[2] ? packages.get(found[2]) : folder;
    if (base !== undefined) (found[1] === '✓' ? green : red).add(posix.join(base, found[3]));
  }
  return { green: [...green].filter(file => !red.has(file)), red: [...red] };
}

// Not through `gh api`: its versions differ in whether they print a log with colours.
let token;
async function logOf(repo, job) {
  token ??= run('gh', 'auth', 'token');
  const answer = await fetch(`https://api.github.com/repos/${repo}/actions/jobs/${job}/logs`, { headers: { authorization: `Bearer ${(await token).trim()}` } });
  if (answer.status === 404) return ''; // a job whose machine was lost left none
  if (!answer.ok) throw new Error(`the log of job ${job}: ${answer.status}`);
  return answer.text();
}

async function main([folder, ...runs]) {
  const repo = (await run('gh', 'repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner')).trim();
  const target = join(folder, 'landed-github.json');
  const all = existsSync(target) ? JSON.parse(readFileSync(target, 'utf8')) : [];
  for (const id of runs) {
    const sha = (await run('gh', 'api', `repos/${repo}/actions/runs/${id}`, '--jq', '.head_sha')).trim();
    const names = await run('git', 'grep', '-E', '^ {2,4}"name": "', sha, '--', ':(glob)apps/*/package.json', ':(glob)packages/*/package.json', ':(glob)packages/plugins/*/package.json');
    const packages = new Map([...names.matchAll(/^[^:]+:([^:]+): +"name": "([^"]+)"/gmu)].map(([, path, name]) => [name, dirname(path)]));
    const jobs = (await run('gh', 'api', '--paginate', `repos/${repo}/actions/runs/${id}/jobs?per_page=100`, '--jq', '.jobs[] | select(.conclusion == "success" or .conclusion == "failure") | .id')).split('\n').filter(Boolean);
    const results = await Promise.all(jobs.map(async job => resultsOf(await logOf(repo, job), packages)));
    const red = [...new Set(results.flatMap(one => one.red))];
    const green = [...new Set(results.flatMap(one => one.green))].filter(file => !red.includes(file));
    all.push([sha, { green, red }]);
    console.log(`${id} at ${sha.slice(0, 11)}: ${green.length} green, ${red.length} red`);
  }
  writeFileSync(`${target}.new`, JSON.stringify(all));
  renameSync(`${target}.new`, target);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
