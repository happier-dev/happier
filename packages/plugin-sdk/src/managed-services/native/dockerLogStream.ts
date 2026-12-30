import { request, type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

export type DockerLogTransport = (signal?: AbortSignal) => Promise<Readonly<{
    stream: Duplex;
    close(): Promise<void>;
}>>;

type LogStream = 'stdout' | 'stderr';

// Docker Engine sends non-TTY logs as ordered stdcopy frames. A pipe read
// can split either the eight-byte header or the payload.
function dockerLogFrames(emit: (stream: LogStream, data: Buffer) => void) {
    const header = Buffer.alloc(8);
    let used = 0;
    let remaining = 0;
    let stream: LogStream = 'stdout';
    return {
        write(bytes: Buffer) {
            while (bytes.length > 0) {
                if (remaining === 0) {
                    const length = Math.min(header.length - used, bytes.length);
                    bytes.copy(header, used, 0, length);
                    used += length;
                    bytes = bytes.subarray(length);
                    if (used < header.length) return;
                    if (header[0] !== 1 && header[0] !== 2) throw new Error('Docker log stream failed');
                    stream = header[0] === 2 ? 'stderr' : 'stdout';
                    remaining = header.readUInt32BE(4);
                    used = 0;
                }
                const length = Math.min(remaining, bytes.length);
                if (length > 0) emit(stream, bytes.subarray(0, length));
                bytes = bytes.subarray(length);
                remaining -= length;
            }
        },
        end() {
            if (used !== 0 || remaining !== 0) throw new Error('Docker log frame incomplete');
        },
    };
}

/** Read the Engine's one ordered log stream over an already admitted Docker transport. */
export async function streamDockerLogs(input: Readonly<{
    id: string;
    tty: boolean | (() => Promise<boolean>);
    tail: number;
    follow?: true;
    signal?: AbortSignal;
}>, open: DockerLogTransport, emit: (stream: LogStream, data: Buffer) => void): Promise<void> {
    input.signal?.throwIfAborted();
    const transport = await open(input.signal);
    const query = new URLSearchParams({ stdout: '1', stderr: '1', tail: String(input.tail) });
    if (input.follow) query.set('follow', '1');
    const req = request({ host: 'docker', path: `/containers/${encodeURIComponent(input.id)}/logs?${query}`,
        headers: { Connection: 'close' }, createConnection: () => transport.stream, signal: input.signal });
    try {
        const response = await new Promise<IncomingMessage>((resolve, reject) => {
            req.on('error', reject);
            req.once('response', resolve);
            req.end();
        });
        if (response.statusCode !== 200) throw new Error('Docker logs unavailable');
        // API 1.42 introduced the unambiguous multiplexed media type.
        // Earlier Engines label both encodings as raw, so use inspect there.
        const version = /^1\.(\d+)$/u.exec(String(response.headers['api-version']));
        const tty = typeof input.tty === 'boolean' ? input.tty
            : response.headers['content-type'] === 'application/vnd.docker.multiplexed-stream' ? false
            : version && Number(version[1]) >= 42 ? true : await input.tty();
        const frames = tty ? undefined : dockerLogFrames(emit);
        for await (const data of response) {
            input.signal?.throwIfAborted();
            if (frames) frames.write(data);
            else emit('stdout', data);
        }
        frames?.end();
        input.signal?.throwIfAborted();
    } finally {
        req.destroy();
        await transport.close();
    }
}
