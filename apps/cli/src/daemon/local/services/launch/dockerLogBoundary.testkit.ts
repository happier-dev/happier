import { Duplex } from 'node:stream';

type LogChunk = readonly [stream: 'stdout' | 'stderr', payload: string | Buffer];

/** Docker stdcopy responses at the native process boundary. */
export function dockerLogFrame(stream: LogChunk[0], payload: LogChunk[1]): Buffer {
    const data = Buffer.from(payload);
    const header = Buffer.alloc(8);
    header[0] = stream === 'stdout' ? 1 : 2;
    header.writeUInt32BE(data.length, 4);
    return Buffer.concat([header, data]);
}

export const dockerLogHeaders = 'HTTP/1.1 200 OK\r\nApi-Version: 1.52\r\n'
    + 'Content-Type: application/vnd.docker.multiplexed-stream\r\nConnection: close\r\n\r\n';

export function fakeDockerLogTransport(serve: (url: URL, socket: Duplex) => void) {
    return async () => {
        const stream = new Duplex({
            read() {},
            write(chunk: Buffer, _encoding, done) {
                try {
                    const url = new URL(chunk.toString().split(' ')[1]!, 'http://docker');
                    serve(url, this);
                    done();
                } catch (error) { done(error instanceof Error ? error : new Error('Fake Docker rejected the request')); }
            },
        });
        return { stream, async close() { stream.destroy(); } };
    };
}

export function fakeDockerLogResponse(chunks: (id: string, query: URLSearchParams) => readonly LogChunk[]) {
    return fakeDockerLogTransport((url, stream) => {
        const id = /^\/containers\/([^/]+)\/logs$/u.exec(url.pathname)?.[1];
        if (!id || url.searchParams.get('stdout') !== '1' || url.searchParams.get('stderr') !== '1') {
            throw new Error('Expected Docker Engine logs for both output channels');
        }
        stream.push(Buffer.from(dockerLogHeaders));
        for (const [channel, data] of chunks(id, url.searchParams)) stream.push(dockerLogFrame(channel, data));
        stream.push(null);
    });
}

export function unexpectedDockerLogInspect(): never {
    throw new Error('The Engine response identifies its log encoding');
}
