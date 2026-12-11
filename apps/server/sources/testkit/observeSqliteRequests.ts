import { db } from "@/storage/db";

type PrismaRequest = Readonly<{ modelName?: string; protocolQuery: { action: string; query?: { arguments?: { query?: unknown } } }; args: unknown;
    transaction?: Readonly<{ kind: string; id?: string }> }>;
type ObservedPrismaRequest = Readonly<{ model?: string; action: string; args: unknown; rawSql?: string; client: unknown; transactionId?: string }>;
type RequestObserver = Readonly<{
    before?: (request: ObservedPrismaRequest) => Promise<void> | void;
    after?: (request: ObservedPrismaRequest, result: unknown) => Promise<void> | void;
}>;

/** Observe the actual selected provider, including its read-snapshot clients. */
export function observePrismaRequests(client: object, observer: RequestObserver): () => void {
    return observeRequestHandler(Reflect.get(client, "_requestHandler"), observer);
}

/**
 * Observe real Prisma SQLite IO of the initialized light-server database, including the
 * clients its read snapshots own: every client of one generated module shares the
 * request handler prototype patched below.
 */
export function observeSqliteRequests(observer: RequestObserver): () => void {
    return observePrismaRequests(db, observer);
}

function observeRequestHandler(handler: unknown, observer: RequestObserver): () => void {
    if (!handler || typeof handler !== "object") throw new Error("Missing Prisma request handler");
    const prototype: object = Object.getPrototypeOf(handler);
    const original: unknown = Reflect.get(prototype, "request");
    if (typeof original !== "function") throw new Error("Missing Prisma request adapter");
    Reflect.set(prototype, "request", async function (this: object, request: PrismaRequest) {
        const query = request.protocolQuery.query?.arguments?.query;
        const observed = {
            model: request.modelName, action: request.protocolQuery.action,
            args: request.args, rawSql: typeof query === "string" ? query : undefined, client: Reflect.get(this, "client"),
            transactionId: request.transaction?.kind === 'itx' ? request.transaction.id : undefined,
        };
        await observer.before?.(observed);
        const result: unknown = await Reflect.apply(original, this, [request]);
        await observer.after?.(observed, result);
        return result;
    });
    return () => { Reflect.set(prototype, "request", original); };
}

/** Count distinct transactions reaching a model on each of the real SQLite clients. */
export async function captureSqliteTransactionModes<T>(
    model: string | undefined,
    run: () => Promise<T>,
): Promise<{ result: T; readSnapshots: number; writeTransactions: number }> {
    const writer = Reflect.get(Reflect.get(db, "_requestHandler"), "client");
    const readers = new Set<string>();
    const writers = new Set<string>();
    const stop = observeSqliteRequests({ before: request => {
        if (request.model !== model || request.transactionId === undefined) return;
        (request.client === writer ? writers : readers).add(request.transactionId);
    } });
    try {
        const result = await run();
        return { result, readSnapshots: readers.size, writeTransactions: writers.size };
    } finally { stop(); }
}
