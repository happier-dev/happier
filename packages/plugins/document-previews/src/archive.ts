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

const utf8Decoder = new TextDecoder();
const utf8FilenameDecoder = new TextDecoder('utf-8', { fatal: true });
const CP437_CHARACTERS = Array.from(
    '\u0000☺☻♥♦♣♠•◘○◙♂♀♪♫☼►◄↕‼¶§▬↨↑↓→←∟↔▲▼ !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~⌂ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ',
);
const INFLATE_INPUT_CHUNK_SIZE = 2048;
const INFLATE_YIELD_INTERVAL_MS = 12;

function decodeZipEntryName(bytes: Uint8Array): string {
    try {
        // Some ZIP writers omit the UTF-8 flag.
        return utf8FilenameDecoder.decode(bytes);
    } catch {
        return Array.from(bytes, byte => CP437_CHARACTERS[byte]!).join('');
    }
}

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
        for (let index = 0; index < count; index += 1) {
            if (offset + 46 > directoryEnd || this.view.getUint32(offset, true) !== 0x02014b50) {
                throw new UnsupportedDocument();
            }
            const nameStart = offset + 46;
            const nameEnd = nameStart + this.view.getUint16(offset + 28, true);
            const next = nameEnd + this.view.getUint16(offset + 30, true) + this.view.getUint16(offset + 32, true);
            if (next > directoryEnd) throw new UnsupportedDocument();

            const name = decodeZipEntryName(bytes.subarray(nameStart, nameEnd));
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

        const maxAllowed = budget.remaining;
        const state: { output: Uint8Array | null } = { output: null };
        let size = 0;
        let truncated = false;
        const inflate = new Inflate(part => {
            const count = Math.min(part.length, budget.remaining);
            if (count < part.length) truncated = true;
            if (count > 0) {
                const slice = count === part.length ? part : part.subarray(0, count);
                if (state.output === null) {
                    const initialCap = Math.min(
                        maxAllowed,
                        Math.max(count, Math.min(entry.size > 0 ? entry.size : 0, 65_536), 4096),
                    );
                    state.output = new Uint8Array(initialCap);
                    state.output.set(slice, 0);
                } else {
                    const needed = size + count;
                    if (needed > state.output.length) {
                        const nextCap = Math.min(maxAllowed, Math.max(needed, state.output.length * 2));
                        const grown = new Uint8Array(nextCap);
                        grown.set(state.output.subarray(0, size), 0);
                        state.output = grown;
                    }
                    state.output.set(slice, size);
                }
                size += count;
                budget.remaining -= count;
            }
        });
        // A DEFLATE length/distance token contributes at most 258 bytes. Feeding small input
        // pieces bounds transient inflater output even when a header lies about decoded size.
        let lastYieldAt = Date.now();
        let chunksSinceClockCheck = 0;
        for (let at = 0; at < compressed.length && !truncated; at += INFLATE_INPUT_CHUNK_SIZE) {
            signal?.throwIfAborted();
            const next = Math.min(at + INFLATE_INPUT_CHUNK_SIZE, compressed.length);
            inflate.push(compressed.subarray(at, next), next === compressed.length);
            chunksSinceClockCheck += 1;
            // Yield on a time slice so Cancel, close or a new selection stays responsive without
            // paying hundreds of timer hops on multi-megabyte compressed members.
            if (next < compressed.length && !truncated && chunksSinceClockCheck >= 16) {
                chunksSinceClockCheck = 0;
                const now = Date.now();
                if (now - lastYieldAt >= INFLATE_YIELD_INTERVAL_MS) {
                    await new Promise<void>(resolve => setTimeout(resolve, 0));
                    lastYieldAt = Date.now();
                }
            }
        }
        if (!truncated && size !== entry.size) throw new UnsupportedDocument();
        const bytes = state.output === null
            ? new Uint8Array(0)
            : size === state.output.length ? state.output : state.output.subarray(0, size);
        return { bytes, truncated };
    }

    async text(name: string, budget: DecodedBudget, signal?: AbortSignal): Promise<string> {
        const entry = this.find(name);
        if (!entry || entry.kind !== 'file') throw new UnsupportedDocument();
        const result = await this.read(entry, budget, signal);
        if (result.truncated) throw new UnsupportedDocument();
        return utf8Decoder.decode(result.bytes);
    }
}
