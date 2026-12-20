/** The reload record this start wrote (source-runtime/reload.json): fresh only when written after `startedAt`.
 * Its per-component captures name the revision each prepared component came from. */
export async function readThisReloadRecord({ stackBaseDir, startedAt }) {
  if (!stackBaseDir) return null;
  const { readFile, stat } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const path = join(stackBaseDir, 'source-runtime', 'reload.json');
  try {
    const [record, info] = await Promise.all([readFile(path, 'utf8').then(JSON.parse), stat(path)]);
    return { status: record?.status ?? null, fresh: info.mtimeMs >= startedAt, sourceCaptures: record?.sourceCaptures ?? {} };
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}
