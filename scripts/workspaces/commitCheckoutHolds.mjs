import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { missingHunk } from './commitCheckoutHunks.mjs';
import { gitIn } from './commitProducerClosure.mjs';

// A checkout file can keep an unlanded edit that conflicts with a landed change.
// Git then shows that landed change as removed by the file, so landing the file
// would silently undo it. This list names those files until their author merges.
// One file per path, so concurrent landings never rewrite each other's holds.
function holdFile(repo, name) {
  const directory = gitIn(repo)(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
  return join(directory, 'p03-checkout-holds', createHash('sha256').update(name).digest('hex'));
}

function readHold(repo, name) {
  try { return JSON.parse(readFileSync(holdFile(repo, name), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
}

function hunkDiff(repo, name, ...trees) {
  return gitIn(repo)(['--literal-pathspecs', 'diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color',
    '--unified=0', '--no-indent-heuristic', '--inter-hunk-context=0', ...trees, '--', name]);
}

/** An existing hold keeps its older starting point. */
export function recordCheckoutHolds(repo, paths, { from, to }) {
  for (const name of paths) {
    const file = holdFile(repo, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.${process.pid}`, JSON.stringify({ path: name, from: readHold(repo, name)?.from ?? from, to }) + '\n');
    renameSync(`${file}.${process.pid}`, file);
  }
}

/** Names each held file whose packet would undo the landed change it lacks. */
export function checkoutHoldFindings({ repo, base, tree, paths, merged = [] }) {
  return paths.filter(name => !merged.includes(name)).flatMap(name => {
    const hold = readHold(repo, name);
    if (!hold) return [];
    const { from, to } = hold;
    // Later landings can move these lines. Compare them at the packet's own base.
    const missing = missingHunk(hunkDiff(repo, name, from, base), hunkDiff(repo, name, base, tree));
    return missing ? [`${name}:${missing}. Another change to the same lines landed while this file had an unlanded edit. `
      + `See it with: git diff ${from.slice(0, 12)} ${to.slice(0, 12)} -- ${name}. Put both changes in the file, then land with --merged ${name}`] : [];
  });
}

/** After a landing, forget the files that now contain the landed change, or whose author merged it. */
export function settleCheckoutHolds({ repo, commit, paths, merged = [] }) {
  for (const name of paths) {
    const hold = readHold(repo, name);
    if (hold && (merged.includes(name) || !missingHunk(hunkDiff(repo, name, hold.from, commit), hunkDiff(repo, name, commit)))) {
      rmSync(holdFile(repo, name), { force: true });
    }
  }
}
