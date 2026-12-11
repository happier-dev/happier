import type { WorkspaceReadHandle } from '@/workspaces/source/workspaceSource';

export async function readFileRange(
  file: Pick<WorkspaceReadHandle, 'read'>,
  offset: number,
  length: number,
  beforeRead: () => void | Promise<void>,
): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let bytesRead = 0;
  while (bytesRead < buffer.length) {
    await beforeRead();
    const chunk = await file.read(buffer, bytesRead, buffer.length - bytesRead, offset + bytesRead);
    if (chunk.bytesRead === 0) break;
    bytesRead += chunk.bytesRead;
  }
  return buffer.subarray(0, bytesRead);
}
