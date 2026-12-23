import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, link, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { publishPreparedFileAtomically } from './writeJsonAtomic';

export async function copyFileAtomically(
  sourcePath: string,
  destinationPath: string,
  options: Readonly<{ replaceExisting?: boolean }> = {},
): Promise<void> {
  const directory = dirname(destinationPath);
  await mkdir(directory, { recursive: true });
  const tempPath = join(directory, `.happier-import-${randomUUID()}.tmp`);
  try {
    await copyFile(sourcePath, tempPath, constants.COPYFILE_EXCL);
    if (options.replaceExisting === false) {
      // Publish without replacing a conversation Gemini may have created in the meantime.
      await link(tempPath, destinationPath);
    } else {
      await publishPreparedFileAtomically(tempPath, destinationPath);
    }
  } finally {
    await rm(tempPath, { force: true });
  }
}
