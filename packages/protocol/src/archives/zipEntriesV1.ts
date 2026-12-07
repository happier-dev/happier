export type ZipEntryV1 = Readonly<{ path: string; directory: boolean; unixMode?: number;
  compressedSize: number; uncompressedSize: number; read(): Promise<Uint8Array> }>;

/** Package binary files without decoding or recompressing their content. */
export async function writeZipEntriesV1(files: Iterable<Readonly<{ path: string; bytes: Uint8Array; unixMode?: number }>>
  | AsyncIterable<Readonly<{ path: string; bytes: Uint8Array; unixMode?: number }>>) {
  const { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } = await import('@zip.js/zip.js');
  const writer = new ZipWriter(new Uint8ArrayWriter());
  for await (const file of files) {
    await writer.add(file.path, new Uint8ArrayReader(file.bytes), {
      level: 0, useWebWorkers: false, externalFileAttributes: ((0o100000 | (file.unixMode ?? 0o644)) << 16) >>> 0,
      msDosCompatible: false,
    });
  }
  return writer.close();
}

/** One operation-local ZIP index; content is decoded only when its entry is read. */
export async function openZipEntriesV1(bytes: Uint8Array, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } = await import('@zip.js/zip.js');
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
  try {
    const byPath = new Map<string, ZipEntryV1 | null>();
    const entries: ZipEntryV1[] = (await reader.getEntries()).map(entry => {
      const mode = entry.msDosCompatible ? undefined : entry.externalFileAttributes >>> 16;
      if (mode !== undefined && (mode & 0o170000) === 0o120000) throw Object.assign(new Error('unsupported_entry'), { code: 'unsupported_entry' });
      let decoded: Promise<Uint8Array> | undefined;
      const result: ZipEntryV1 = {
        path: entry.filename, directory: entry.directory, compressedSize: entry.compressedSize, uncompressedSize: entry.uncompressedSize,
        ...(mode === undefined ? {} : { unixMode: mode & 0o7777 }),
        read() {
          signal?.throwIfAborted();
          if (entry.directory || !entry.getData) return Promise.reject(new Error('zip_entry_unreadable'));
          decoded ??= entry.getData(new Uint8ArrayWriter(), { checkSignature: true, signal });
          return decoded;
        },
      };
      // Preserve all-entry callers' archive order; selected lookup requires an
      // unambiguous resource rather than silently choosing a duplicate name.
      byPath.set(entry.filename, byPath.has(entry.filename) ? null : result);
      return result;
    });
    return {
      entries,
      read(path: string): Promise<Uint8Array> {
        let entry = byPath.get(path);
        if (entry === undefined) {
          // Some manifests spell a file's case differently; never guess between entries.
          const foldedPath = path.toLowerCase();
          const matches = entries.filter(candidate => candidate.path.toLowerCase() === foldedPath);
          entry = matches.length === 1 ? matches[0] : undefined;
        }
        return entry ? entry.read() : Promise.reject(new Error('zip_entry_unreadable'));
      },
      close: () => reader.close(),
    };
  } catch (error) { await reader.close(); throw error; }
}
