export type ZipEntryV1 = Readonly<{ path: string; directory: boolean; unixMode?: number;
  compressedSize: number; uncompressedSize: number; read(): Promise<Uint8Array> }>;

/** Package binary files, storing them as-is unless the caller selects deflate. */
export async function writeZipEntriesV1(
  files: Iterable<Readonly<{ path: string; bytes: Uint8Array; unixMode?: number }>>
    | AsyncIterable<Readonly<{ path: string; bytes: Uint8Array; unixMode?: number }>>,
  options?: Readonly<{ compression?: 'deflate'; signal?: AbortSignal }>,
) {
  options?.signal?.throwIfAborted();
  const { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } = await import('@zip.js/zip.js');
  const writer = new ZipWriter(new Uint8ArrayWriter());
  for await (const file of files) {
    options?.signal?.throwIfAborted();
    await writer.add(file.path, new Uint8ArrayReader(file.bytes), {
      ...(options?.compression === 'deflate' ? {} : { level: 0 }),
      ...(options?.signal ? { signal: options.signal } : {}),
      useWebWorkers: false, externalFileAttributes: ((0o100000 | (file.unixMode ?? 0o644)) << 16) >>> 0,
      msDosCompatible: false,
    });
  }
  options?.signal?.throwIfAborted();
  return writer.close();
}

/** One operation-local ZIP index; content is decoded only when its entry is read. */
export async function openZipEntriesV1(bytes: Uint8Array, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } = await import('@zip.js/zip.js');
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
  // Enforce the indexed length at the sink before the buffer can grow.
  class EntryWriter extends Uint8ArrayWriter {
    private bytesWritten = 0;

    constructor(private readonly byteSize: number) {
      super();
    }

    override writeUint8Array(chunk: Uint8Array): void {
      if (chunk.byteLength > this.byteSize - this.bytesWritten) throw new Error('zip_entry_size_mismatch');
      super.writeUint8Array(chunk);
      this.bytesWritten += chunk.byteLength;
    }
  }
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
          decoded ??= entry.getData(new EntryWriter(entry.uncompressedSize), { checkSignature: true, signal });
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

/** Match the selected file set by exact path and size before inflating its entries. */
export async function readExactZipFilesV1(
  bytes: Uint8Array,
  files: readonly Readonly<{ path: string; byteSize: number }>[],
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, Uint8Array> | null> {
  const archive = await openZipEntriesV1(bytes, signal);
  try {
    const remaining = new Map(files.map(file => [file.path, file.byteSize]));
    if (archive.entries.length !== files.length || archive.entries.length !== remaining.size) return null;
    for (const entry of archive.entries) {
      if (entry.directory || remaining.get(entry.path) !== entry.uncompressedSize) return null;
      remaining.delete(entry.path);
    }

    const decoded = new Map<string, Uint8Array>();
    for (const entry of archive.entries) decoded.set(entry.path, await entry.read());
    signal?.throwIfAborted();
    return decoded;
  } finally {
    await archive.close();
  }
}
