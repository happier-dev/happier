import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { missingHunk } from './commitCheckoutHunks.mjs';
import { gitIn } from './commitProducerClosure.mjs';

// A checkout file can keep an unlanded edit that conflicts with a landed change.
// Git then shows that landed change as removed by the file, so landing the file
// would silently undo it. This list names those files until their author merges.
const holdsPath = repo => join(gitIn(repo)(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim(), 'p03-checkout-holds.json');

function readHolds(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
}

function writeHolds(path, holds) {
  if (!Object.keys(holds).length) return rmSync(path, { force: true });
  writeFileSync(`${path}.${process.pid}`, JSON.stringify(holds, null, 2) + '\n');
  renameSync(`${path}.${process.pid}`, path);
}

function hunkDiff(repo, name, ...trees) {
  return gitIn(repo)(['--literal-pathspecs', 'diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color',
    '--unified=0', '--no-indent-heuristic', '--inter-hunk-context=0', ...trees, '--', name]);
}

/** The caller holds the publication lock. An existing hold keeps its older starting point. */
export function recordCheckoutHolds(repo, paths, { from, to }) {
  if (!paths.length) return;
  const path = holdsPath(repo);
  const holds = readHolds(path);
  for (const name of paths) holds[name] = { from: holds[name]?.from ?? from, to };
  writeHolds(path, holds);
}

/** Names each held file whose packet would undo the landed change it lacks. */
export function checkoutHoldFindings({ repo, base, tree, paths, merged = [] }) {
  const holds = readHolds(holdsPath(repo));
  return paths.filter(name => holds[name] && !merged.includes(name)).flatMap(name => {
    const { from, to } = holds[name];
    // Later landings can move these lines. Compare them at the packet's own base.
    const missing = missingHunk(hunkDiff(repo, name, from, base), hunkDiff(repo, name, base, tree));
    return missing ? [`${name}:${missing}. Another change to the same lines landed while this file had an unlanded edit. `
      + `See it with: git diff ${from.slice(0, 12)} ${to.slice(0, 12)} -- ${name}. Put both changes in the file, then land with --merged ${name}`] : [];
  });
}

/** After a landing, forget the files that now contain the landed change, or whose author merged it. */
export function settleCheckoutHolds({ repo, commit, paths, merged = [] }) {
  const path = holdsPath(repo);
  const holds = readHolds(path);
  const settled = paths.filter(name => holds[name] && (merged.includes(name)
    || !missingHunk(hunkDiff(repo, name, holds[name].from, commit), hunkDiff(repo, name, commit))));
  if (!settled.length) return;
  for (const name of settled) delete holds[name];
  writeHolds(path, holds);
}
