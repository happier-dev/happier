/**
 * Expo streams and React Native's global Response are different implementations:
 * the latter stringifies a ReadableStream body. Keep the stream here and use the
 * platform Response only for conversions that require its Blob/FormData types.
 */
export function createReadLifetimeResponse(source: Response, body: ResponseBody): Response {
    return new ReadLifetimeResponse(source, body);
}

/**
 * Create a streaming read-lifetime Response backed by a single ReadableStream
 * (avoiding a redundant trackBody wrapper stream on streaming consumers).
 */
export function createTrackedReadLifetimeResponse(
    source: Response,
    createSource: (markUsed: () => void) => UnderlyingDefaultSource<ResponseBodyChunk>,
    readAllBytes?: () => Promise<Uint8Array<ArrayBuffer>>,
): Response {
    return new ReadLifetimeResponse(source, { createSource, readAllBytes: readAllBytes ?? null });
}

/**
 * Create a buffered read-lifetime Response directly from received bytes with zero
 * ReadableStream allocations unless a consumer explicitly accesses `.body`.
 */
export function createBufferedReadLifetimeResponse(
    source: Response,
    bytes: Uint8Array<ArrayBuffer>,
): Response {
    return new BufferedReadLifetimeResponse(source, bytes, false);
}

export async function bufferReadLifetimeResponse(source: Response): Promise<Response> {
    const bytes = new Uint8Array(await source.arrayBuffer());
    return createBufferedReadLifetimeResponse(source, bytes);
}

type ResponseBody = NonNullable<Response['body']>;
/** The platform Response body's chunk type (`Uint8Array<ArrayBuffer>` under current DOM types). */
export type ResponseBodyChunk = ResponseBody extends ReadableStream<infer Chunk> ? Chunk : never;
type ReactNativeFormData = Awaited<ReturnType<globalThis.Response['formData']>>;
type ResponseFormData = globalThis.FormData & ReactNativeFormData;
type BodyState = { stream: ResponseBody; used: boolean };
const sharedTextDecoder = new TextDecoder();

function trackBody(body: ResponseBody): BodyState {
    let reader: ReadableStreamDefaultReader<ResponseBodyChunk> | undefined;
    const state: BodyState = {
        used: false,
        stream: new ReadableStream<ResponseBodyChunk>({
            async pull(controller) {
                state.used = true;
                reader ??= body.getReader();
                try {
                    const chunk = await reader.read();
                    if (chunk.done) {
                        reader.releaseLock();
                        controller.close();
                    } else controller.enqueue(chunk.value);
                } catch (error) { controller.error(error); }
            },
            cancel(reason) {
                state.used = true;
                return reader ? reader.cancel(reason) : body.cancel(reason);
            },
        // Do not pre-read: bodyUsed changes when a consumer actually reads.
        }, { highWaterMark: 0 }),
    };
    return state;
}

class BufferedReadLifetimeResponse implements Response {
    readonly headers: Headers;
    readonly ok: boolean;
    readonly redirected: boolean;
    readonly status: number;
    readonly statusText: string;
    readonly type: ResponseType;
    readonly url: string;
    private readonly bufferedBytes: Uint8Array<ArrayBuffer>;
    private shared: boolean;
    private used = false;
    private stream: ResponseBody | null = null;

    constructor(source: Response, bytes: Uint8Array<ArrayBuffer>, shared: boolean) {
        this.headers = new Headers(source.headers);
        this.ok = source.ok;
        this.redirected = source.redirected;
        this.status = source.status;
        this.statusText = source.statusText;
        this.type = source.type;
        this.url = source.url;
        this.bufferedBytes = bytes;
        this.shared = shared;
    }

    get body(): ResponseBody {
        if (this.stream === null) {
            let emitted = false;
            const bytes = this.bufferedBytes;
            this.stream = new ReadableStream<ResponseBodyChunk>({
                pull: controller => {
                    this.used = true;
                    if (!emitted) {
                        emitted = true;
                        if (bytes.byteLength > 0) {
                            controller.enqueue(this.shared ? bytes.slice() : bytes);
                        }
                    }
                    controller.close();
                },
                cancel: () => {
                    this.used = true;
                },
            }, { highWaterMark: 0 });
        }
        return this.stream;
    }

    get bodyUsed(): boolean {
        return this.used;
    }

    clone(): Response {
        if (this.used || this.stream?.locked) throw new TypeError('Response body is already used');
        if (this.stream !== null) {
            const [original, cloned] = this.stream.tee();
            const originalTracked = trackBody(original);
            this.stream = originalTracked.stream;
            return createReadLifetimeResponse(this, cloned);
        }
        this.shared = true;
        return new BufferedReadLifetimeResponse(this, this.bufferedBytes, true);
    }

    private consumeBytes(): Uint8Array<ArrayBuffer> {
        if (this.used || this.stream?.locked) throw new TypeError('Response body is already used');
        this.used = true;
        return this.bufferedBytes;
    }

    async arrayBuffer(): Promise<ArrayBuffer> {
        const bytes = this.consumeBytes();
        if (!this.shared && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
            return bytes.buffer;
        }
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }

    async bytes(): Promise<Uint8Array<ArrayBuffer>> {
        const bytes = this.consumeBytes();
        return this.shared ? bytes.slice() : bytes;
    }

    async text(): Promise<string> {
        return sharedTextDecoder.decode(this.consumeBytes());
    }

    async json(): Promise<unknown> {
        return JSON.parse(sharedTextDecoder.decode(this.consumeBytes()));
    }

    async blob(): Promise<Blob> {
        return new Response(await this.arrayBuffer(), { headers: this.headers }).blob();
    }

    async formData(): Promise<ResponseFormData> {
        const formData = await new Response(await this.arrayBuffer(), { headers: this.headers }).formData();
        return formData as unknown as ResponseFormData;
    }
}

type LazyBodyConfig = Readonly<{
    createSource: (markUsed: () => void) => UnderlyingDefaultSource<ResponseBodyChunk>;
    readAllBytes: (() => Promise<Uint8Array<ArrayBuffer>>) | null;
}>;

class ReadLifetimeResponse implements Response {
    readonly headers: Headers;
    readonly ok: boolean;
    readonly redirected: boolean;
    readonly status: number;
    readonly statusText: string;
    readonly type: ResponseType;
    readonly url: string;
    private state: BodyState | null;
    private used = false;
    private readonly lazy: LazyBodyConfig | null;

    constructor(source: Response, bodyOrState: ResponseBody | BodyState | LazyBodyConfig) {
        this.headers = new Headers(source.headers);
        this.ok = source.ok;
        this.redirected = source.redirected;
        this.status = source.status;
        this.statusText = source.statusText;
        this.type = source.type;
        this.url = source.url;
        if ('createSource' in bodyOrState) {
            this.state = null;
            this.lazy = bodyOrState;
        } else {
            this.state = 'stream' in bodyOrState && 'used' in bodyOrState ? bodyOrState : trackBody(bodyOrState);
            this.lazy = null;
        }
    }

    private ensureState(): BodyState {
        if (this.state === null) {
            const state: BodyState = {
                used: this.used,
                stream: null as unknown as ResponseBody,
            };
            const markUsed = () => {
                state.used = true;
                this.used = true;
            };
            state.stream = new ReadableStream<ResponseBodyChunk>(this.lazy!.createSource(markUsed), { highWaterMark: 0 });
            this.state = state;
        }
        return this.state;
    }

    get body(): ResponseBody { return this.ensureState().stream; }
    get bodyUsed(): boolean { return this.state !== null ? this.state.used : this.used; }

    clone(): Response {
        if (this.bodyUsed || this.state?.stream.locked) throw new TypeError('Response body is already used');
        const state = this.ensureState();
        const [original, cloned] = state.stream.tee();
        this.state = trackBody(original);
        return createReadLifetimeResponse(this, cloned);
    }

    private async readDirectBytes(): Promise<Uint8Array<ArrayBuffer> | null> {
        if (this.state !== null || this.lazy === null || this.lazy.readAllBytes === null) {
            return null;
        }
        if (this.used) throw new TypeError('Response body is already used');
        this.used = true;
        return await this.lazy.readAllBytes();
    }

    async arrayBuffer(): Promise<ArrayBuffer> {
        const direct = await this.readDirectBytes();
        if (direct !== null) {
            if (direct.byteOffset === 0 && direct.byteLength === direct.buffer.byteLength) {
                return direct.buffer;
            }
            return direct.buffer.slice(direct.byteOffset, direct.byteOffset + direct.byteLength);
        }
        if (this.bodyUsed || this.body.locked) throw new TypeError('Response body is already used');
        const reader = this.body.getReader();
        const chunks: Uint8Array[] = [];
        let length = 0;
        try {
            while (true) {
                const chunk = await reader.read();
                if (chunk.done) break;
                chunks.push(chunk.value);
                length += chunk.value.byteLength;
            }
        } finally { reader.releaseLock(); }
        if (chunks.length === 1) {
            const only = chunks[0]!;
            if (only.buffer instanceof ArrayBuffer) {
                if (only.byteOffset === 0 && only.byteLength === only.buffer.byteLength) {
                    return only.buffer;
                }
                return only.buffer.slice(only.byteOffset, only.byteOffset + only.byteLength);
            }
        }
        const bytes = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return bytes.buffer;
    }

    async bytes(): Promise<Uint8Array<ArrayBuffer>> {
        const direct = await this.readDirectBytes();
        if (direct !== null) return direct;
        return new Uint8Array(await this.arrayBuffer());
    }

    async text(): Promise<string> {
        const direct = await this.readDirectBytes();
        if (direct !== null) return sharedTextDecoder.decode(direct);
        return sharedTextDecoder.decode(await this.arrayBuffer());
    }

    async json(): Promise<unknown> { return JSON.parse(await this.text()); }
    async blob(): Promise<Blob> {
        return new Response(await this.arrayBuffer(), { headers: this.headers }).blob();
    }
    async formData(): Promise<ResponseFormData> {
        const formData = await new Response(await this.arrayBuffer(), { headers: this.headers }).formData();
        return formData as unknown as ResponseFormData;
    }
}
