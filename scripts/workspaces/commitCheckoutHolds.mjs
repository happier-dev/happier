import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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

/** An existing hold keeps its older starting point. */
export function recordCheckoutHolds(repo, paths, { from, to }) {
  for (const name of paths) {
    const file = holdFile(repo, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.${process.pid}`, JSON.stringify({ path: name, from: readHold(repo, name)?.from ?? from, to }) + '\n');
    renameSync(`${file}.${process.pid}`, file);
  }
}

