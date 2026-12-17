import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { acquireLock } from './fileLock.mjs';
import { boardVersion, boardWriterLockPath, readBoardPrepend } from './boardPublication.mjs';
import { isAllLeads, parseBoardHeading, readBoardHeadingChunks } from './postBoardEntry.mjs';

const headerFor = stat => Buffer.from(JSON.stringify([2, boardVersion(stat)]) + '\n');

async function statBoard(board) {
  try { return await fs.stat(board, { bigint: true }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

// Keep one copy of each heading. A watcher can decode just its own rows
// without constructing every other subscriber's recipient lists and roles.
function routingSnapshot() {
  const byName = Object.create(null);
  const broadcasts = [];
  const rows = [];
  let bytes = 0;
  return {
    add({ heading, entries, affects }) {
      if (entries.some(isAllLeads)) broadcasts.push(bytes);
      for (const { names } of entries) {
        for (const name of names) (byName[name] ??= []).push(bytes);
      }
      const row = Buffer.from(JSON.stringify([heading, affects]) + '\n');
      rows.push(row);
      bytes += row.length;
    },
    finish() {
      return { index: { byName, broadcasts, bytes }, data: Buffer.concat(rows, bytes) };
    },
  };
}

function select({ index: { byName, broadcasts }, data }, names) {
  const offsets = new Set(broadcasts);
  for (const name of names) {
    if (Object.hasOwn(byName, name)) for (const offset of byName[name]) offsets.add(offset);
  }
  const headings = [];
  for (const offset of [...offsets].sort((a, b) => a - b)) {
    const end = data.indexOf(10, offset);
    if (end < 0) return;
    const [heading, affects] = JSON.parse(data.toString('utf8', offset, end));
    const parsed = parseBoardHeading(heading);
    if (!parsed) return;
    headings.push({ ...parsed, heading, affects: affects ?? undefined });
  }
  return headings;
}

async function readPublished(file, stat, names) {
  if (!stat) return;
  let handle;
  try {
    handle = await fs.open(file, 'r');
    const expected = headerFor(stat);
    const actual = Buffer.alloc(expected.length);
    const { bytesRead } = await handle.read(actual, 0, actual.length, null);
    if (bytesRead !== expected.length || !expected.equals(actual)) return;
    const data = await handle.readFile();
    const start = data.indexOf(10) + 1;
    if (!start) return;
    const index = JSON.parse(data.toString('utf8', 0, start));
    if (data.length - start !== index.bytes) return;
    const headings = select({ index, data: data.subarray(start) }, names);
    if (headings) return { stat, headings };
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  } finally {
    await handle?.close();
  }
}

async function publish(file, { stat, snapshot }) {
  const draft = `${file}.${randomUUID()}.tmp`;
  try {
    const index = Buffer.from(JSON.stringify(snapshot.index) + '\n');
    await fs.writeFile(draft, [headerFor(stat), index, snapshot.data], { flag: 'wx', mode: Number(stat.mode & 0o777n) });
    await fs.rename(draft, file);
  } finally {
    await fs.rm(draft, { force: true });
  }
}

async function readSource(board, signal, names, prepend) {
  let file;
  try { file = await fs.open(board, 'r'); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  try {
    const stat = await file.stat({ bigint: true });
    if (prepend && boardVersion(stat) !== boardVersion(prepend.stat)) return null;
    const count = prepend?.bytes ?? Number(stat.size);
    const headings = [];
    const routes = prepend ? undefined : routingSnapshot();
    if (count) await readBoardHeadingChunks(file.createReadStream({
      autoClose: false, start: 0, end: count - 1, signal,
    }), routes ? routes.add : entry => headings.push(entry));
    // A concurrent edit gets a new observation, and the unstable bytes never
    // become the shared result.
    if (boardVersion(await file.stat({ bigint: true })) !== boardVersion(stat)) return null;
    if (!routes) return { stat, headings };
    const snapshot = routes.finish();
    return { stat, headings: select(snapshot, names), snapshot };
  } finally {
    await file.close();
  }
}

async function readStableBoard(board, signal, names) {
  while (!signal.aborted) {
    try {
      const result = await readSource(board, signal, names);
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

export function createSharedBoardReader(names) {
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
          const result = await readSource(board, signal, names, { stat, bytes });
          if (result) return finish(result);
        }
      } catch (error) {
        if (signal.aborted) return null;
        console.error(`Board prepend unavailable: ${error.message}`);
      }
    }
    let acquired;
    const readCurrent = async () => readPublished(snapshot, await statBoard(board), names);
    try {
      const cached = await readPublished(snapshot, stat, names);
      if (cached) return finish(cached);
      await fs.mkdir(directory, { recursive: true });
      acquired = await acquireLock(path.join(directory, `${path.basename(board)}.lock`), {
        readPublished: readCurrent,
        signal,
      });
    } catch {
      // Explicit or archived boards can live somewhere we cannot write.
      return finish(await readStableBoard(board, signal, names));
    }
    if (acquired.published) return finish(acquired.published);
    try {
      if (signal.aborted) return null;
      // Another reader can publish between the last check and acquiring.
      const current = await readCurrent().catch(() => undefined);
      if (current) return finish(current);
      const result = await readStableBoard(board, signal, names);
      if (result) {
        await publish(snapshot, result).catch(error => console.error(`Board routing snapshot unavailable: ${error.message}`));
      }
      return finish(result);
    } finally {
      await acquired.release().catch(error => console.error(`Board reader lock cleanup failed: ${error.message}`));
    }
  };
}
