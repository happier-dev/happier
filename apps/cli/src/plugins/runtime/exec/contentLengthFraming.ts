const HEADER_TERMINATOR = Buffer.from('\r\n\r\n', 'ascii');
const CONTENT_LENGTH_HEADER_LINE = /^content-length\s*:/iu;
const CONTENT_LENGTH_HEADER_VALUE = /^content-length\s*:\s*([0-9]+)\s*$/iu;

export function encodeContentLengthFrame(frame: Uint8Array): Buffer {
    const header = `Content-Length: ${frame.byteLength}\r\n\r\n`;
    const headerLength = Buffer.byteLength(header, 'ascii');
    const encoded = Buffer.allocUnsafe(headerLength + frame.byteLength);
    encoded.write(header, 0, headerLength, 'ascii');
    encoded.set(frame, headerLength);
    return encoded;
}

export function attachContentLengthFrameReader(
    stream: NodeJS.ReadableStream,
    onFrame: (frame: Uint8Array) => void,
    options: Readonly<{
        maxFrameBytes?: number;
        onError(error: Error): void;
        onEnd?(): void;
        onTrailingPartialFrame(frame: Uint8Array): void;
    }>,
): () => void {
    const chunks: Buffer[] = [];
    let headIndex = 0;
    let headOffset = 0;
    let bufferedBytes = 0;
    let scanChunkIndex = 0;
    let scanOffset = 0;
    let scanState = 0;
    let scannedHeaderBytes = 0;
    let expectedPayloadBytes: number | null = null;
    let detached = false;

    const resetHeaderScan = (): void => {
        scanChunkIndex = headIndex;
        scanOffset = headOffset;
        scanState = 0;
        scannedHeaderBytes = 0;
    };

    const compactChunksIfNeeded = (): void => {
        if (headIndex === chunks.length) {
            chunks.length = 0;
            headIndex = 0;
            headOffset = 0;
            scanChunkIndex = 0;
            scanOffset = 0;
        } else if (headIndex >= 64 && headIndex * 2 >= chunks.length) {
            chunks.copyWithin(0, headIndex);
            chunks.length -= headIndex;
            scanChunkIndex = Math.max(0, scanChunkIndex - headIndex);
            headIndex = 0;
        }
    };

    const clearBuffer = (): void => {
        chunks.length = 0;
        headIndex = 0;
        headOffset = 0;
        bufferedBytes = 0;
        resetHeaderScan();
    };

    const skipBytes = (count: number): void => {
        let remaining = count;
        while (remaining > 0 && headIndex < chunks.length) {
            const current = chunks[headIndex]!;
            const available = current.byteLength - headOffset;
            if (remaining < available) {
                headOffset += remaining;
                bufferedBytes -= remaining;
                remaining = 0;
            } else {
                remaining -= available;
                bufferedBytes -= available;
                headIndex += 1;
                headOffset = 0;
            }
        }
        compactChunksIfNeeded();
    };

    const consumeInto = (target: Uint8Array, length: number): void => {
        let written = 0;
        while (written < length && headIndex < chunks.length) {
            const current = chunks[headIndex]!;
            const available = current.byteLength - headOffset;
            const take = Math.min(available, length - written);
            target.set(current.subarray(headOffset, headOffset + take), written);
            written += take;
            bufferedBytes -= take;
            if (take < available) {
                headOffset += take;
            } else {
                headIndex += 1;
                headOffset = 0;
            }
        }
        compactChunksIfNeeded();
    };

    const detach = (): void => {
        if (detached) return;
        detached = true;
        stream.removeListener('data', onData);
        stream.removeListener('end', onEnd);
        stream.removeListener('close', onEnd);
        stream.removeListener('error', onStreamError);
    };

    const fail = (message: string, cause?: unknown): void => {
        if (detached) return;
        detach();
        clearBuffer();
        try {
            options.onError(new Error(message, cause === undefined ? undefined : { cause }));
        } catch {
            // Reader failure reporting is isolated from the stream boundary.
        }
    };

    const parseHeaderBuffer = (header: Buffer): boolean => {
        for (let i = 0; i < header.byteLength; i += 1) {
            if (header[i]! > 0x7f) {
                fail('Content-length frame header must use ASCII encoding');
                return false;
            }
        }
        const lines = header.toString('ascii').split('\r\n');
        let lengthLine: string | null = null;
        for (const line of lines) {
            if (!CONTENT_LENGTH_HEADER_LINE.test(line)) continue;
            if (lengthLine !== null) {
                fail('Content-length frame requires exactly one Content-Length header');
                return false;
            }
            lengthLine = line;
        }
        if (lengthLine === null) {
            fail('Content-length frame requires exactly one Content-Length header');
            return false;
        }
        const lengthMatch = CONTENT_LENGTH_HEADER_VALUE.exec(lengthLine);
        const length = lengthMatch ? Number(lengthMatch[1]) : Number.NaN;
        if (!Number.isSafeInteger(length) || length < 0) {
            fail('Content-length frame requires a non-negative safe integer length');
            return false;
        }
        if (options.maxFrameBytes !== undefined && length > options.maxFrameBytes) {
            fail(`Content-length frame exceeded the configured size limit (${options.maxFrameBytes} bytes)`);
            return false;
        }
        expectedPayloadBytes = length;
        return true;
    };

    const readHeader = (): boolean => {
        if (bufferedBytes < HEADER_TERMINATOR.byteLength) return false;

        // Fast path: header terminator sits inside the head chunk on a fresh scan.
        if (scannedHeaderBytes === 0 && headIndex < chunks.length) {
            const firstChunk = chunks[headIndex]!;
            const foundIndex = firstChunk.indexOf(HEADER_TERMINATOR, headOffset);
            if (foundIndex >= 0) {
                const header = firstChunk.subarray(headOffset, foundIndex);
                const consumeLen = foundIndex - headOffset + HEADER_TERMINATOR.byteLength;
                if (!parseHeaderBuffer(header)) return false;
                skipBytes(consumeLen);
                resetHeaderScan();
                return true;
            }
        }

        // Incremental state-machine scan across chunk boundaries without Buffer.concat.
        while (scanChunkIndex < chunks.length) {
            const chunk = chunks[scanChunkIndex]!;
            for (let i = scanOffset; i < chunk.byteLength; i += 1) {
                const byte = chunk[i]!;
                scannedHeaderBytes += 1;
                if (scanState === 0) {
                    if (byte === 0x0d) scanState = 1;
                } else if (scanState === 1) {
                    if (byte === 0x0a) scanState = 2;
                    else if (byte !== 0x0d) scanState = 0;
                } else if (scanState === 2) {
                    if (byte === 0x0d) scanState = 3;
                    else scanState = 0;
                } else if (byte === 0x0a) {
                    const headerLength = scannedHeaderBytes - HEADER_TERMINATOR.byteLength;
                    const header = Buffer.allocUnsafe(headerLength);
                    consumeInto(header, headerLength);
                    skipBytes(HEADER_TERMINATOR.byteLength);
                    resetHeaderScan();
                    return parseHeaderBuffer(header);
                } else {
                    scanState = byte === 0x0d ? 1 : 0;
                }
            }
            scanChunkIndex += 1;
            scanOffset = 0;
        }
        return false;
    };

    const processBuffer = (): void => {
        while (!detached) {
            if (expectedPayloadBytes === null && !readHeader()) return;
            if (expectedPayloadBytes === null || bufferedBytes < expectedPayloadBytes) return;
            const frame = new Uint8Array(expectedPayloadBytes);
            consumeInto(frame, expectedPayloadBytes);
            expectedPayloadBytes = null;
            resetHeaderScan();
            try {
                onFrame(frame);
            } catch (error) {
                fail('Content-length frame callback failed', error);
            }
        }
    };

    function onData(chunk: unknown): void {
        if (detached) return;
        const bytes = Buffer.isBuffer(chunk)
            ? chunk
            : chunk instanceof Uint8Array
                ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
                : Buffer.from(String(chunk));
        if (bytes.byteLength > 0) {
            chunks.push(bytes);
            bufferedBytes += bytes.byteLength;
        }
        processBuffer();
    }
    function onEnd(): void {
        if (detached) return;
        detach();
        if (bufferedBytes > 0 || expectedPayloadBytes !== null) {
            const remaining = new Uint8Array(bufferedBytes);
            consumeInto(remaining, bufferedBytes);
            options.onTrailingPartialFrame(remaining);
        } else {
            options.onEnd?.();
        }
    }
    function onStreamError(error: unknown): void {
        fail('Content-length frame stream failed', error);
    }

    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('close', onEnd);
    stream.on('error', onStreamError);
    return detach;
}
