import { Inflate } from 'fflate';
import { HARD_OPENABLE_CONTENT_MAX_BYTES_V1 } from '@happier-dev/plugin-sdk/ui';

export class UnsupportedDocument extends Error {}

export type ArchiveEntry = Readonly<{
    name: string;
    kind: 'folder' | 'symlink' | 'file';
    compression: number;
    flags: number;
    compressedSize: number;
    size: number;
    offset: number;
}>;

// One decoded-byte budget covers the metadata or selected page and every related member it reads.
export function createDecodedBudget() {
    return { remaining: HARD_OPENABLE_CONTENT_MAX_BYTES_V1 };
}

type DecodedBudget = ReturnType<typeof createDecodedBudget>;
type Decoded = Readonly<{ bytes: Uint8Array; truncated: boolean }>;

export class DocumentArchive {
    readonly entries: readonly ArchiveEntry[];
    private readonly byName = new Map<string, ArchiveEntry>();
    private readonly view: DataView;
    private readonly directory: number;

    constructor(private readonly bytes: Uint8Array) {
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const end = this.findDirectoryEnd();
        const count = this.view.getUint16(end + 10, true);
        this.directory = this.view.getUint32(end + 16, true);
        const directoryEnd = this.directory + this.view.getUint32(end + 12, true);
        if (this.view.getUint16(end + 4, true) !== 0 || this.view.getUint16(end + 6, true) !== 0
            || count !== this.view.getUint16(end + 8, true) || directoryEnd > end) {
            throw new UnsupportedDocument();
        }
        let offset = this.directory;
        const entries: ArchiveEntry[] = [];
        const decoder = new TextDecoder();
        for (let index = 0; index < count; index += 1) {
            if (offset + 46 > directoryEnd || this.view.getUint32(offset, true) !== 0x02014b50) {
                throw new UnsupportedDocument();
            }
            const nameStart = offset + 46;
            const nameEnd = nameStart + this.view.getUint16(offset + 28, true);
            const next = nameEnd + this.view.getUint16(offset + 30, true) + this.view.getUint16(offset + 32, true);
            if (next > directoryEnd) throw new UnsupportedDocument();

            const name = decoder.decode(bytes.subarray(nameStart, nameEnd));
            const unixKind = this.view.getUint16(offset + 40, true) & 0xf000;
            const entry: ArchiveEntry = {
                name,
                kind: unixKind === 0xa000 ? 'symlink' : name.endsWith('/') || unixKind === 0x4000 ? 'folder' : 'file',
                compression: this.view.getUint16(offset + 10, true),
                flags: this.view.getUint16(offset + 8, true),
                compressedSize: this.view.getUint32(offset + 20, true),
                size: this.view.getUint32(offset + 24, true),
                offset: this.view.getUint32(offset + 42, true),
            };
            entries.push(entry);
            if (!this.byName.has(name)) this.byName.set(name, entry);
            offset = next;
        }
        this.entries = entries;
    }

    private findDirectoryEnd(): number {
        // The conventional ZIP end record's trailing comment length is an unsigned 16-bit value.
        for (let end = this.bytes.byteLength - 22; end >= Math.max(0, this.bytes.byteLength - 22 - 0xffff); end -= 1) {
            if (this.view.getUint32(end, true) === 0x06054b50
                && end + 22 + this.view.getUint16(end + 20, true) === this.bytes.byteLength) return end;
        }
        throw new UnsupportedDocument();
    }

    find(name: string): ArchiveEntry | undefined {
        return this.byName.get(name);
    }

    async read(entry: ArchiveEntry, budget: DecodedBudget, signal?: AbortSignal): Promise<Decoded> {
        signal?.throwIfAborted();
        const { offset } = entry;
        if ((entry.flags & 1) !== 0 || entry.kind === 'folder' || offset + 30 > this.directory
            || this.view.getUint32(offset, true) !== 0x04034b50) throw new UnsupportedDocument();
        const start = offset + 30 + this.view.getUint16(offset + 26, true) + this.view.getUint16(offset + 28, true);
        const end = start + entry.compressedSize;
        if (end > this.directory) throw new UnsupportedDocument();
        const compressed = this.bytes.subarray(start, end);

        if (entry.compression === 0) {
            const size = Math.min(compressed.length, budget.remaining);
            const truncated = size < compressed.length;
            if (!truncated && entry.size !== size) throw new UnsupportedDocument();
            budget.remaining -= size;
            return { bytes: compressed.subarray(0, size), truncated };
        }
        if (entry.compression !== 8 || compressed.length === 0) throw new UnsupportedDocument();

        const parts: Uint8Array[] = [];
        let size = 0;
        let truncated = false;
        const inflate = new Inflate(part => {
            const count = Math.min(part.length, budget.remaining);
            if (count > 0) parts.push(count === part.length ? part : part.slice(0, count));
            truncated = count < part.length;
            size += count;
            budget.remaining -= count;
        });
        // A DEFLATE length/distance token contributes at most 258 bytes. Feeding small input
        // pieces bounds transient inflater output even when a header lies about decoded size.
        const inputChunkSize = 1024;
        for (let at = 0; at < compressed.length && !truncated; at += inputChunkSize) {
            signal?.throwIfAborted();
            const next = Math.min(at + inputChunkSize, compressed.length);
            inflate.push(compressed.subarray(at, next), next === compressed.length);
            // Yield between batches so the viewer can process Cancel, close or a new selection.
            if (next < compressed.length && !truncated && next % (16 * inputChunkSize) === 0) {
                await new Promise<void>(resolve => setTimeout(resolve, 0));
            }
        }
        if (!truncated && size !== entry.size) throw new UnsupportedDocument();
        if (parts.length === 1) return { bytes: parts[0], truncated };
        const output = new Uint8Array(size);
        let writeOffset = 0;
        for (const part of parts) {
            output.set(part, writeOffset);
            writeOffset += part.length;
        }
        return { bytes: output, truncated };
    }

    async text(name: string, budget: DecodedBudget, signal?: AbortSignal): Promise<string> {
        const entry = this.find(name);
        if (!entry || entry.kind !== 'file') throw new UnsupportedDocument();
        const result = await this.read(entry, budget, signal);
        if (result.truncated) throw new UnsupportedDocument();
        return new TextDecoder().decode(result.bytes);
    }
}
