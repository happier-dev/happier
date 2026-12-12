import { writeZipEntriesV1 } from '@happier-dev/plugin-sdk/resources';

export async function designPngArchive(images: Iterable<{ path: string; png(): Promise<Blob> }>): Promise<Blob> {
  async function* entries() {
    for (const { path, png } of images) {
      yield { path, bytes: new Uint8Array(await (await png()).arrayBuffer()) };
    }
  }
  const bytes = await writeZipEntriesV1(entries());
  return new Blob([Uint8Array.from(bytes)], { type: 'application/zip' });
}

export function saveDesignFile(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  // The download has its own reference to the bytes once it starts; the URL is released after this task.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
