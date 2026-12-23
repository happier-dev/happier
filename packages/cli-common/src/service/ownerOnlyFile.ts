import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';

import { createPersonalHomePathProtection } from '../firstPartyRuntime/personalHome/protection.js';

/**
 * Writes a Server settings file that only its own user can read. An existing file is narrowed before
 * the new contents reach it, and keeps its identity (a linked file stays linked).
 */
export async function writeOwnerOnlyTextFile(path: string, contents: string): Promise<void> {
  const protect = createPersonalHomePathProtection();
  await mkdir(dirname(path), { recursive: true });
  const existed = existsSync(path);
  if (existed) await protect(path, 'file');
  await writeFile(path, contents, { encoding: 'utf8', mode: 0o600 });
  // Windows takes a new file's access from its folder, not from the creation mode.
  if (!existed) await protect(path, 'file');
}
