import { createProtectedLocalStateFileExclusive, openProtectedLocalStateFileWithStats, readProtectedLocalStateFile } from '@/utils/fs/protectedLocalState';

function isErrno(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

async function openPartition(path: string, durability: 'cache' | undefined) {
  try {
    return await openProtectedLocalStateFileWithStats(path, 'a+');
  } catch (error) {
    if (!isErrno(error, 'ENOENT')) throw error;
  }
  try {
    await createProtectedLocalStateFileExclusive(path, '', { durability });
  } catch (error) {
    if (!isErrno(error, 'EEXIST')) throw error;
  }
  return openProtectedLocalStateFileWithStats(path, 'a+');
}

export async function appendProtectedJsonl(path: string, records: readonly unknown[], durability?: 'cache'): Promise<void> {
  const { handle, stats: { size } } = await openPartition(path, durability);
  try {
    const tail = Buffer.alloc(1);
    if (size > 0) await handle.read(tail, 0, 1, size - 1);
    // Keep an unterminated record invalid even if a later append follows it.
    const separator = size > 0 && tail[0] !== 10 ? '!\n' : '';
    await handle.writeFile(separator + records.map(record => JSON.stringify(record) + '\n').join(''), 'utf8');
    if (durability !== 'cache') await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function readProtectedJsonl(path: string): Promise<unknown[] | null> {
  let contents: string;
  try {
    contents = await readProtectedLocalStateFile(path);
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return null;
    throw error;
  }
  // The newline commits the row. The interrupted final line has no newline.
  const lines = contents.split('\n');
  lines.pop();
  return lines.flatMap(line => {
    try { return [JSON.parse(line) as unknown]; } catch { return []; }
  });
}
