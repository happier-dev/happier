import { rm } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { z } from 'zod/mini';

import { createProtectedLocalStateFileExclusive } from '@/utils/fs/protectedLocalState';

const pathSchema = z.string().check(z.refine(isAbsolute));
export const SessionSecretFileOperationSchema = z.discriminatedUnion('operation', [
  z.strictObject({ kind: z.literal('session_secret_file'), operation: z.literal('write'), path: pathSchema, value: z.string() }),
  z.strictObject({ kind: z.literal('session_secret_file'), operation: z.literal('remove'), path: pathSchema }),
]);
export type SessionSecretFileOperation = z.infer<typeof SessionSecretFileOperationSchema>;

/** Called under the OS identity admitted for the Session. The caller chooses the file, or a Session's whole folder to remove. */
export async function executeSessionSecretFileOperation(operation: SessionSecretFileOperation): Promise<void> {
  if (operation.operation === 'remove') {
    await rm(operation.path, { force: true, recursive: true });
    return;
  }
  const bytes = Buffer.from(operation.value, 'utf8');
  try { await createProtectedLocalStateFileExclusive(operation.path, bytes); }
  finally { bytes.fill(0); }
}
