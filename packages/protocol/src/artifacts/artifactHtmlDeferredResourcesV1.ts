import {
    ARTIFACT_HTML_RESOURCE_READ_V1,
    ARTIFACT_HTML_RESOURCE_RESULT_V1,
    readArtifactHtmlResourceRequestV1,
    type ArtifactHtmlResourceRequestV1,
    type ArtifactHtmlResourceResponseV1,
    type ArtifactHtmlResourceTransportV1,
} from './artifactHtmlResourceWireV1.js';

export type ArtifactHtmlDeferredResourceV1 = Readonly<{ path: string; mime: string }>;
export type ArtifactHtmlDeferredResourcesV1 = Readonly<Record<string, ArtifactHtmlDeferredResourceV1>>;

class ArtifactResourceError extends TypeError {
    constructor(readonly code: string) {
        super(code);
    }
}

export function createArtifactResourceClient() {
    type PendingResource = Readonly<{
        request: ArtifactHtmlResourceRequestV1;
        resolve(bytes: ArrayBuffer): void;
        reject(error: unknown): void;
    }>;
    let id = 0;
    let send: ((request: ArtifactHtmlResourceRequestV1) => void) | undefined;
    let disconnected = false;
    const pending = new Map<number, PendingResource>();
    // Keep a declared startup file only until its worker takes it.
    const startup = new Map<string, Promise<ArrayBuffer>>();
    const declared = new Set<string>();
    function sendResource(resource: PendingResource) {
        try {
            send?.(resource.request);
        } catch (error) {
            pending.delete(resource.request.id);
            resource.reject(error);
        }
    }
    const transport: ArtifactHtmlResourceTransportV1 = {
        connect(post) {
            if (send || disconnected) return;
            send = post;
            pending.forEach(sendResource);
        },
        receive(data) {
            if (typeof data !== 'object' || data === null || Reflect.get(data, 'kind') !== ARTIFACT_HTML_RESOURCE_RESULT_V1) return false;
            const key: unknown = Reflect.get(data, 'id');
            const resource = typeof key === 'number' ? pending.get(key) : undefined;
            if (!resource) return true;
            pending.delete(resource.request.id);
            const bytes: unknown = Reflect.get(data, 'bytes');
            const code: unknown = Reflect.get(data, 'code');
            if (bytes instanceof ArrayBuffer) resource.resolve(bytes);
            else resource.reject(new ArtifactResourceError(typeof code === 'string' ? code : 'artifact_source_unavailable'));
            return true;
        },
        disconnect() {
            disconnected = true;
            for (const resource of pending.values()) resource.reject(new ArtifactResourceError('artifact_lease_revoked'));
            pending.clear();
            startup.clear();
        },
    };
    function requestBytes(path: string, signal?: AbortSignal): Promise<ArrayBuffer> {
        return new Promise((resolve, reject) => {
            const request = { kind: ARTIFACT_HTML_RESOURCE_READ_V1, path, id: ++id } as const;
            const abort = () => {
                pending.delete(request.id);
                reject(signal?.reason);
            };
            signal?.addEventListener('abort', abort, { once: true });
            const resource: PendingResource = {
                request,
                resolve(bytes) {
                    signal?.removeEventListener('abort', abort);
                    resolve(bytes);
                },
                reject(error) {
                    signal?.removeEventListener('abort', abort);
                    reject(error);
                },
            };
            pending.set(request.id, resource);
            sendResource(resource);
        });
    }

    function keepForStartup(path: string): Promise<ArrayBuffer> {
        const bytes = requestBytes(path);
        startup.set(path, bytes);
        void bytes.catch(() => startup.delete(path));
        return bytes;
    }

    return {
        transport,
        preload(paths: readonly string[]) {
            for (const path of paths) {
                declared.add(path);
                void keepForStartup(path);
            }
        },
        read(path: string, signal?: AbortSignal, consumer?: 'worker-script' | 'worker-resource'): Promise<ArrayBuffer> {
            if (signal?.aborted) return Promise.reject(signal.reason);
            if (disconnected) return Promise.reject(new ArtifactResourceError('artifact_lease_revoked'));
            // A page that starts its viewer again waits for the same file, and the new worker takes that answer.
            const bytes = startup.get(path) ?? (!consumer && declared.has(path) ? keepForStartup(path) : undefined);
            if (!bytes) return requestBytes(path, signal);
            return new Promise<ArrayBuffer>((resolve, reject) => {
                const abort = () => reject(signal?.reason);
                signal?.addEventListener('abort', abort, { once: true });
                void bytes.then(value => {
                    signal?.removeEventListener('abort', abort);
                    if (signal?.aborted) return;
                    if (disconnected) { reject(new ArtifactResourceError('artifact_lease_revoked')); return; }
                    if (consumer) startup.delete(path);
                    // The worker port transfers ownership. Other reads may still
                    // be using the same admitted response within the page.
                    resolve(consumer === 'worker-resource' ? value.slice(0) : value);
                }, error => {
                    signal?.removeEventListener('abort', abort);
                    reject(error);
                });
            });
        },
    };
}

export function installArtifactDeferredXhr(
    findResource: (source: string) => ArtifactHtmlDeferredResourceV1 | undefined,
    read: ReturnType<typeof createArtifactResourceClient>['read'],
) {
    type State = {
        resource: ArtifactHtmlDeferredResourceV1;
        controller: AbortController;
        waitingForBytes: boolean;
    };
    const requests = new WeakMap<XMLHttpRequest, State>();
    const { open, send, abort } = XMLHttpRequest.prototype;
    XMLHttpRequest.prototype.open = function(method: string, source: string | URL, async = true, user?: string | null, password?: string | null) {
        requests.get(this)?.controller.abort();
        requests.delete(this);
        const resource = findResource(String(source));
        if (resource && (!async || method.toUpperCase() !== 'GET')) {
            throw new DOMException('Deferred bundle resources support asynchronous GET', 'InvalidAccessError');
        }
        if (resource) requests.set(this, { resource, controller: new AbortController(), waitingForBytes: false });
        return Reflect.apply(open, this, [method, source, async, user, password]);
    };
    XMLHttpRequest.prototype.send = function(body?: Document | XMLHttpRequestBodyInit | null) {
        const state = requests.get(this);
        if (!state) return send.call(this, body);
        if (this.readyState !== XMLHttpRequest.OPENED || state.waitingForBytes) {
            throw new DOMException('Request cannot be sent', 'InvalidStateError');
        }
        state.waitingForBytes = true;
        const xhr = this;
        void read(state.resource.path, state.controller.signal).then(bytes => {
            if (requests.get(xhr) !== state) return;
            state.waitingForBytes = false;
            const address = URL.createObjectURL(new Blob([bytes], { type: state.resource.mime }));
            const release = () => URL.revokeObjectURL(address);
            try {
                open.call(xhr, 'GET', address, true);
                xhr.addEventListener('loadend', release, { once: true });
                send.call(xhr);
                if (requests.get(xhr) === state) requests.delete(xhr);
            } catch (error) {
                xhr.removeEventListener('loadend', release);
                release();
                throw error;
            }
        }).catch(error => {
            if (requests.get(xhr) !== state || state.controller.signal.aborted) return;
            requests.delete(xhr);
            abort.call(xhr);
            xhr.dispatchEvent(new ErrorEvent('error', { error }));
            xhr.dispatchEvent(new ProgressEvent('loadend'));
        });
    };
    XMLHttpRequest.prototype.abort = function() {
        const state = requests.get(this);
        state?.controller.abort();
        requests.delete(this);
        abort.call(this);
        if (state?.waitingForBytes) {
            this.dispatchEvent(new ProgressEvent('abort'));
            this.dispatchEvent(new ProgressEvent('loadend'));
        }
    };
}

// The native worker starts once the lease answers. Clone messages at post time
// so reads in flight preserve Worker transfer and structured clone semantics.
export function launchDeferredArtifactWorker(start: (signal: AbortSignal) => Promise<Worker | null>): EventTarget {
    type WorkerMessage = Readonly<{ data: unknown; transfer: Transferable[] }>;
    const waiting: WorkerMessage[] = [];
    let worker: Worker | null = null;
    const lifetime = new AbortController();
    const stopped = () => lifetime.signal.aborted;
    const target = new class extends EventTarget {
        onmessage: ((event: MessageEvent) => void) | null = null;
        onmessageerror: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: ErrorEvent) => void) | null = null;

        postMessage(data: unknown, options?: Transferable[] | StructuredSerializeOptions) {
            if (stopped()) return;
            const transfer = Array.isArray(options) ? options : options?.transfer ?? [];
            if (worker) worker.postMessage(data, transfer);
            else waiting.push(structuredClone({ data, transfer }, { transfer }));
        }

        terminate() {
            lifetime.abort();
            worker?.terminate();
            waiting.length = 0;
        }
    }();
    const dispatchError = (event: ErrorEvent) => {
        target.onerror?.(event);
        target.dispatchEvent(event);
    };
    void start(lifetime.signal).then(ready => {
        if (!ready) return;
        if (stopped()) {
            ready.terminate();
            return;
        }
        worker = ready;
        for (const type of ['message', 'messageerror'] as const) {
            ready.addEventListener(type, original => {
                const event = new MessageEvent(type, { data: original.data, ports: [...original.ports] });
                (type === 'message' ? target.onmessage : target.onmessageerror)?.call(target, event);
                target.dispatchEvent(event);
            });
        }
        ready.addEventListener('error', original => {
            const event = new ErrorEvent('error', { message: original.message, error: original.error, cancelable: true });
            dispatchError(event);
            if (event.defaultPrevented) original.preventDefault();
        });
        for (const message of waiting) ready.postMessage(message.data, message.transfer);
        waiting.length = 0;
    }).catch(error => {
        waiting.length = 0;
        if (!stopped()) dispatchError(new ErrorEvent('error', { error, message: String(error) }));
    });
    return target;
}

export function serveArtifactWorkerResources(
    port: MessagePort,
    resources: ArtifactHtmlDeferredResourcesV1,
    read: ReturnType<typeof createArtifactResourceClient>['read'],
    signal: AbortSignal,
): void {
    const paths = new Set(Object.values(resources).map(resource => resource.path));
    signal.addEventListener('abort', () => port.close(), { once: true });
    port.onmessage = ({ data }: MessageEvent<unknown>) => {
        const request = readArtifactHtmlResourceRequestV1(data);
        if (!request) return;
        const response = { kind: ARTIFACT_HTML_RESOURCE_RESULT_V1, id: request.id } as const;
        const bytes = paths.has(request.path) ? read(request.path, signal, 'worker-resource') : Promise.reject(new ArtifactResourceError('artifact_file_not_declared'));
        void bytes.then(bytes => {
            port.postMessage({ ...response, bytes } satisfies ArtifactHtmlResourceResponseV1, [bytes]);
        }, error => {
            const code = error instanceof ArtifactResourceError ? error.code : 'artifact_source_unavailable';
            port.postMessage({ ...response, code } satisfies ArtifactHtmlResourceResponseV1);
        });
    };
}
