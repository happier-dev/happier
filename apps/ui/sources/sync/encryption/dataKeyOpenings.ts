import type { CryptoWorkerWorkClass } from './nativeCryptoWorker/types';

export type DataKeyOpeningValue = Readonly<{ encoded: string; artifactId?: string }>;

type Opening = {
    cacheKey: string;
    value: DataKeyOpeningValue;
    envelope: Envelope;
    workClass: CryptoWorkerWorkClass;
    result: Promise<Uint8Array | null>;
    resolve: (key: Uint8Array | null) => void;
    reject: (error: unknown) => void;
};
type Envelope = { key?: Uint8Array; openings: Map<CryptoWorkerWorkClass, Opening> };
type Scope = { entries: Map<string, Envelope>; pending: Map<CryptoWorkerWorkClass, Opening[]>; abort: AbortController };

/**
 * The opening was stopped before it completed: the caller's signal or currentness,
 * or this Encryption's scope (generation, recipient, Account material) ended. It is
 * not a refusal and not a failure, so a reader publishes no new state for it.
 * `null` from an opening means only a completed cryptographic refusal.
 */
export class DataKeyOpeningCancelledError extends Error {
    constructor() {
        super('Data-key opening was cancelled before it completed');
        this.name = 'DataKeyOpeningCancelledError';
    }
}

export function isDataKeyOpeningCancelled(error: unknown): error is DataKeyOpeningCancelledError {
    return error instanceof DataKeyOpeningCancelledError;
}

/** Pure opening custody inside Encryption; row/access admission remains with each reader. */
export class DataKeyOpenings {
    private readonly scopes = new Map<string, Scope>();
    constructor(private readonly copyKey: (key: Uint8Array) => Uint8Array = key => key.slice()) {}

    clear(): void {
        for (const key of this.scopes.keys()) this.delete(key);
    }

    delete(key: string): void {
        const scope = this.scopes.get(key);
        this.scopes.delete(key);
        scope?.abort.abort();
    }

    deleteGeneration(generationKey: string): void {
        for (const key of this.scopes.keys()) {
            if (key.startsWith(`${generationKey}\u0000`)) this.delete(key);
        }
    }

    /** Null represents a refusal or a failure the requesting reader handles as unavailable. */
    async open(values: readonly DataKeyOpeningValue[], options: Readonly<{
        scopeKey: string;
        isScopeCurrent: () => boolean;
        shouldContinue?: () => boolean;
        signal?: AbortSignal;
        workClass?: CryptoWorkerWorkClass;
        onUnavailable?: (error: unknown, index: number) => boolean;
        open: (values: readonly DataKeyOpeningValue[], signal: AbortSignal, publish: (index: number, key: Uint8Array) => void)
            => Promise<Array<Uint8Array | null>>;
    }>): Promise<Array<Uint8Array | null>> {
        const isCurrent = () => options.isScopeCurrent()
            && options.signal?.aborted !== true && options.shouldContinue?.() !== false;
        if (!isCurrent()) throw new DataKeyOpeningCancelledError();
        let scope = this.scopes.get(options.scopeKey);
        if (!scope) {
            scope = { entries: new Map(), pending: new Map(), abort: new AbortController() };
            this.scopes.set(options.scopeKey, scope);
        }
        const owner = scope;
        const workClass = options.workClass ?? 'bulk';
        const reads = values.map((value, index) => {
            const cacheKey = value.artifactId === undefined ? value.encoded : JSON.stringify([value.encoded, value.artifactId]);
            let envelope = owner.entries.get(cacheKey);
            if (!envelope) {
                envelope = { openings: new Map() };
                owner.entries.set(cacheKey, envelope);
            }
            const material = envelope;
            if (material.key) return Promise.resolve().then(() => {
                if (!isCurrent()) throw new DataKeyOpeningCancelledError();
                return this.copyKey(material.key!);
            });
            // Same-key interactive demand may bypass held bulk work; completed pure openings are shared.
            let entry = material.openings.get(workClass);
            if (!entry) {
                let resolve!: Opening['resolve'];
                let reject!: Opening['reject'];
                const result = new Promise<Uint8Array | null>((accept, refuse) => { resolve = accept; reject = refuse; });
                entry = { cacheKey, value, envelope: material, workClass, result, resolve, reject };
                material.openings.set(workClass, entry);
                let pending = owner.pending.get(workClass);
                if (!pending) {
                    pending = [];
                    owner.pending.set(workClass, pending);
                    void Promise.resolve().then(async () => {
                        const entries = owner.pending.get(workClass)!;
                        owner.pending.delete(workClass);
                        const publish = (index: number, key: Uint8Array) => {
                            if (!options.isScopeCurrent()) return;
                            const item = entries[index]!;
                            item.envelope.key ??= this.copyKey(key);
                            item.resolve(item.envelope.key);
                        };
                        try {
                            const keys = options.isScopeCurrent()
                                ? await options.open(entries.map(item => item.value), owner.abort.signal, publish) : [];
                            entries.forEach((item, index) => {
                                const key = keys[index];
                                if (key) publish(index, key);
                                item.resolve(null);
                            });
                        } catch (error) {
                            for (const item of entries) item.reject(error);
                        } finally {
                            for (const item of entries) {
                                if (item.envelope.openings.get(item.workClass) === item) item.envelope.openings.delete(item.workClass);
                                if (!item.envelope.key && item.envelope.openings.size === 0
                                    && owner.entries.get(item.cacheKey) === item.envelope) owner.entries.delete(item.cacheKey);
                            }
                            if (owner.entries.size === 0 && this.scopes.get(options.scopeKey) === owner) this.scopes.delete(options.scopeKey);
                        }
                    });
                }
                pending.push(entry);
            }
            const opening = entry;
            return new Promise<Uint8Array | null>((accept, reject) => {
                let finished = false;
                const leave = () => {
                    finished = true;
                    options.signal?.removeEventListener('abort', cancel);
                };
                const cancel = () => { if (!finished) { leave(); reject(new DataKeyOpeningCancelledError()); } };
                options.signal?.addEventListener('abort', cancel, { once: true });
                if (options.signal?.aborted) cancel();
                void opening.result.then(key => {
                    if (finished) return;
                    leave();
                    if (isCurrent()) accept(key ? this.copyKey(key) : null);
                    else reject(new DataKeyOpeningCancelledError());
                }, error => {
                    if (finished) return;
                    leave();
                    if (!isCurrent()) reject(new DataKeyOpeningCancelledError());
                    else if (options.onUnavailable?.(error, index)) accept(null);
                    else reject(error);
                });
            });
        });
        const keys = await Promise.all(reads);
        if (!isCurrent()) throw new DataKeyOpeningCancelledError();
        return keys;
    }
}
