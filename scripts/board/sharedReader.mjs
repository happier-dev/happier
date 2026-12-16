import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { acquireLock } from './fileLock.mjs';
import { boardVersion, boardWriterLockPath, readBoardPrepend } from './boardPublication.mjs';
import { readBoardHeadingChunks } from './postBoardEntry.mjs';

const headerFor = stat => Buffer.from(JSON.stringify(boardVersion(stat)) + '\n');

async function statBoard(board) {
  try { return await fs.stat(board, { bigint: true }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function readPublished(file, stat) {
  if (!stat) return;
  let handle;
  try {
    handle = await fs.open(file, 'r');
    const expected = headerFor(stat);
    const actual = Buffer.alloc(expected.length);
    const { bytesRead } = await handle.read(actual, 0, actual.length, null);
    if (bytesRead !== expected.length || !expected.equals(actual)) return;
    const headings = JSON.parse(await handle.readFile('utf8'));
    if (Array.isArray(headings)) return { stat, headings };
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  } finally {
    await handle?.close();
  }
}

async function publish(file, { stat, headings }) {
  const draft = `${file}.${randomUUID()}.tmp`;
  try {
    const routes = headings.map(({ heading, sender, entries, kind, affects }) => ({
      heading, sender, kind, affects,
      entries: entries.map(({ raw, names, role }) => ({ raw, names: [...names], role })),
    }));
    const content = headerFor(stat).toString() + JSON.stringify(routes) + '\n';
    await fs.writeFile(draft, content, { flag: 'wx', mode: Number(stat.mode & 0o777n) });
    await fs.rename(draft, file);
  } finally {
    await fs.rm(draft, { force: true });
  }
}

async function readSource(board, signal, prepend) {
  let file;
  try { file = await fs.open(board, 'r'); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  try {
    const stat = await file.stat({ bigint: true });
    if (prepend && boardVersion(stat) !== boardVersion(prepend.stat)) return null;
    const count = prepend?.bytes ?? Number(stat.size);
    const headings = count === 0 ? [] : await readBoardHeadingChunks(file.createReadStream({
      autoClose: false, start: 0, end: count - 1, signal,
    }));
    // A concurrent edit gets a new observation, and the unstable bytes never
    // become the shared result.
    if (boardVersion(await file.stat({ bigint: true })) !== boardVersion(stat)) return null;
    return { stat, headings };
  } finally {
    await file.close();
  }
}

async function readStableBoard(board, signal) {
  while (!signal.aborted) {
    try {
      const result = await readSource(board, signal);
      if (result !== null) return result;
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
  return null;
}

async function readCommittedPrepend(board, previous, stat, signal) {
  const readHint = () => readBoardPrepend(board, previous, stat);
  const ready = await readHint();
  if (ready) return ready;

  // The replacement can wake us before the writer publishes the version it
  // committed. Join that same writer lock only during this publication gap.
  const lock = boardWriterLockPath(board);
  try { await fs.lstat(lock); }
  catch (error) { if (error.code === 'ENOENT') return readHint(); throw error; }
  const { published, release } = await acquireLock(lock, { readPublished: readHint, signal });
  if (release) {
    await release().catch(error => console.error(`Board writer lock cleanup failed: ${error.message}`));
    return readHint();
  }
  return published;
}

export function createSharedBoardReader() {
  const positions = new Map();
  return async function readBoard(board, signal) {
    const stat = await statBoard(board);
    if (!stat) {
      positions.delete(board);
      return [];
    }
    const last = positions.get(board);
    if (last && boardVersion(last) === boardVersion(stat)) return [];
    const directory = path.join(path.dirname(board), '.tmp', 'routing');
    const snapshot = path.join(directory, `${path.basename(board)}.routing.jsonl`);
    const finish = result => {
      if (result === null) return null;
      if (result === undefined) {
        positions.delete(board);
        return [];
      }
      positions.set(board, result.stat);
      return result.headings;
    };
    if (last) {
      try {
        const bytes = await readCommittedPrepend(board, last, stat, signal);
        if (bytes) {
          const result = await readSource(board, signal, { stat, bytes });
          if (result) return finish(result);
        }
      } catch (error) {
        if (signal.aborted) return null;
        console.error(`Board prepend unavailable: ${error.message}`);
      }
    }
    let acquired;
    const readCurrent = async () => readPublished(snapshot, await statBoard(board));
    try {
      const cached = await readPublished(snapshot, stat);
      if (cached) return finish(cached);
      await fs.mkdir(directory, { recursive: true });
      acquired = await acquireLock(path.join(directory, `${path.basename(board)}.lock`), {
        readPublished: readCurrent,
        signal,
      });
    } catch {
      // Explicit or archived boards can live somewhere we cannot write.
      return finish(await readStableBoard(board, signal));
    }
    if (acquired.published) return finish(acquired.published);
    try {
      if (signal.aborted) return null;
      // Another reader can publish between the last check and acquiring.
      const current = await readCurrent().catch(() => undefined);
      if (current) return finish(current);
      const result = await readStableBoard(board, signal);
      if (result) {
        await publish(snapshot, result).catch(error => console.error(`Board routing snapshot unavailable: ${error.message}`));
      }
      return finish(result);
    } finally {
      await acquired.release().catch(error => console.error(`Board reader lock cleanup failed: ${error.message}`));
    }
  };
}
