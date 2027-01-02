import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { replacePersonalHomeFileDurably } from './durableFile.js';
import { resolvePersonalHomeRuntimeArtifactPaths, type PersonalHomeRuntimeLayout } from './layout.js';
import type { PersonalHomePathProtection } from './protection.js';

/** A content key no published description can have, so the server's first publication counts as a change. */
const UNPUBLISHED_CONTENT_KEY = `v1:n:${'0'.repeat(64)}`;

/**
 * A backup doesn't carry the number of the Home's last connection description, while apps and other computers
 * remember it and only follow a higher one. The server counts on from this record, so a restored Home starts
 * from the current time in seconds: above every number the Home reached by counting, or by an earlier restore.
 * The server owns the record's format and keeps refusing one it can't read.
 *
 * The server's `--materialize-iroh-endpoint-descriptor` command doesn't fit here: it is admitted only for the
 * destination of a running Home move, and never while a restore is still replacing data. It also fails without a
 * usable endpoint setup and drops a kept endpoint pin when Iroh isn't available; a good restore must do neither.
 */
export async function advanceRestoredHomeConnectionDescriptorRevision(
  layout: PersonalHomeRuntimeLayout,
  protectPath: PersonalHomePathProtection,
): Promise<void> {
  const path = resolvePersonalHomeRuntimeArtifactPaths(layout).irohEndpointDescriptorPath;
  const restoredRevision = Math.floor(Date.now() / 1000);
  let record: Record<string, unknown> = { revision: restoredRevision, contentKey: UNPUBLISHED_CONTENT_KEY };
  try {
    const current = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown> | null;
    // A higher number stays; an unreadable one is the server's to refuse.
    if (!Number.isSafeInteger(current?.revision) || Number(current?.revision) >= restoredRevision) return;
    record = { ...current, revision: restoredRevision };
  } catch (error) {
    if (error instanceof SyntaxError) return;
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (await mkdir(dirname(path), { recursive: true, mode: 0o700 })) await protectPath(dirname(path), 'directory');
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    await protectPath(temporary, 'file');
    await replacePersonalHomeFileDurably(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
