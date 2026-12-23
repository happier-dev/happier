export type TarEntryV1 = Readonly<{ path: string; bytes: Uint8Array; unixMode?: number }>;

function invalidTar(): never {
    throw Object.assign(new Error('tar_invalid'), { code: 'tar_invalid' });
}

/** Read regular files from a gzip-compressed tar archive without executing or materializing its contents. */
export async function readTarGzipEntriesV1(
    content: Uint8Array,
    signal?: AbortSignal,
    include: (path: string) => boolean = () => true,
): Promise<readonly TarEntryV1[]> {
    signal?.throwIfAborted();
    if (content[0] !== 0x1f || content[1] !== 0x8b) invalidTar();
    const stream = new Blob([new Uint8Array(content)]).stream().pipeThrough(new DecompressionStream('gzip'));
    const tar = new Uint8Array(await new Response(stream).arrayBuffer());
    const decoder = new TextDecoder();
    const text = (header: Uint8Array, start: number, size: number) => decoder.decode(header.subarray(start, start + size)).split('\0')[0]!;
    const files: TarEntryV1[] = [];
    for (let offset = 0; offset + 512 <= tar.length;) {
        signal?.throwIfAborted();
        const header = tar.subarray(offset, offset + 512);
        if (header.every(byte => byte === 0)) break;
        const name = text(header, 0, 100);
        const prefix = text(header, 345, 155);
        const path = prefix ? `${prefix}/${name}` : name;
        const sizeText = text(header, 124, 12).trim();
        if (!/^[0-7]+$/u.test(sizeText)) invalidTar();
        const size = Number.parseInt(sizeText, 8);
        const type = header[156];
        offset += 512;
        if (!Number.isSafeInteger(size) || offset + size > tar.length) invalidTar();
        if (type === 0 || type === 0x30) {
            if (include(path)) {
                const modeText = text(header, 100, 8).trim();
                const mode = modeText && /^[0-7]+$/u.test(modeText) ? Number.parseInt(modeText, 8) & 0o7777 : undefined;
                files.push({ path, bytes: tar.slice(offset, offset + size), ...(mode === undefined ? {} : { unixMode: mode }) });
            }
        } else if (type !== 0x35 && type !== 0x78 && type !== 0x67) {
            invalidTar();
        }
        offset += Math.ceil(size / 512) * 512;
    }
    return files;
}
