export type TarEntryV1 = Readonly<{ path: string; bytes: Uint8Array; unixMode?: number }>;

function invalidTar(): never {
    throw Object.assign(new Error('tar_invalid'), { code: 'tar_invalid' });
}

/** PAX record lengths count bytes and include their trailing newline. */
function readPaxPath(body: Uint8Array, decoder: TextDecoder): string | undefined {
    let path: string | undefined;
    for (let offset = 0; offset < body.length;) {
        const separator = body.indexOf(0x20, offset);
        if (separator === -1) invalidTar();
        const length = decoder.decode(body.subarray(offset, separator));
        if (!/^[0-9]+$/u.test(length)) invalidTar();
        const end = offset + Number(length);
        if (end <= separator + 1 || end > body.length || body[end - 1] !== 0x0a) invalidTar();
        const record = body.subarray(separator + 1, end - 1);
        const equals = record.indexOf(0x3d);
        if (equals <= 0) invalidTar();
        if (decoder.decode(record.subarray(0, equals)) === 'path') {
            path = decoder.decode(record.subarray(equals + 1));
        }
        offset = end;
    }
    return path;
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
    let nextPath: string | undefined;
    for (let offset = 0; offset + 512 <= tar.length;) {
        signal?.throwIfAborted();
        const header = tar.subarray(offset, offset + 512);
        if (header.every(byte => byte === 0)) break;
        const sizeText = text(header, 124, 12).trim();
        if (!/^[0-7]+$/u.test(sizeText)) invalidTar();
        const size = Number.parseInt(sizeText, 8);
        const type = header[156];
        offset += 512;
        if (!Number.isSafeInteger(size) || offset + size > tar.length) invalidTar();
        const body = tar.subarray(offset, offset + size);
        offset += Math.ceil(size / 512) * 512;
        if (type === 0x78) { // PAX per-file header.
            nextPath = readPaxPath(body, decoder) ?? nextPath;
            continue;
        }
        if (type === 0x4c) { // Long-name header for the next member.
            nextPath = text(body, 0, body.length);
            continue;
        }
        if (type === 0x67) continue; // PAX global metadata.

        const pathOverride = nextPath;
        nextPath = undefined;
        if (type === 0x35) continue; // Directory.
        if (type !== 0 && type !== 0x30) invalidTar();

        const name = text(header, 0, 100);
        const prefix = text(header, 345, 155);
        const path = pathOverride || (prefix ? `${prefix}/${name}` : name);
        if (include(path)) {
            const modeText = text(header, 100, 8).trim();
            const mode = modeText && /^[0-7]+$/u.test(modeText) ? Number.parseInt(modeText, 8) & 0o7777 : undefined;
            files.push({ path, bytes: body.slice(), ...(mode === undefined ? {} : { unixMode: mode }) });
        }
    }
    return files;
}
