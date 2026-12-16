import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const transientBoardPath = board => path.join(path.dirname(board), '.tmp', path.basename(board));
export const boardWriterLockPath = board => `${transientBoardPath(board)}.lock`;
export const boardVersion = stat => [1, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');

const prependPath = board => `${transientBoardPath(board)}.prepend.json`;

// One replaceable hint from the canonical writer. A reader can skip the old
// suffix only when both of the versions it observed match this publication.
export async function publishBoardPrepend(board, before, after, bytes) {
  const pointer = prependPath(board);
  const draft = `${pointer}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(draft, JSON.stringify({
      before: boardVersion(before), after: boardVersion(after), bytes,
    }), { flag: 'wx', mode: Number(after.mode & 0o777n) });
    await fs.rename(draft, pointer);
  } finally {
    await fs.rm(draft, { force: true });
  }
}

export async function readBoardPrepend(board, before, after) {
  try {
    const hint = JSON.parse(await fs.readFile(prependPath(board), 'utf8'));
    if (hint.before === boardVersion(before) && hint.after === boardVersion(after)
      && Number.isSafeInteger(hint.bytes) && hint.bytes > 0
      && BigInt(hint.bytes) === after.size - before.size) return hint.bytes;
  } catch (error) {
    if (!['ENOENT', 'EACCES', 'EISDIR'].includes(error.code) && !(error instanceof SyntaxError)) throw error;
  }
}
