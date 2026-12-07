import { createRedisCommandObserver, type RedisCommandObserver } from "./redisMetrics";

type Thenable<T = unknown> = {
    then: (onfulfilled?: (value: T) => unknown, onrejected?: (reason: unknown) => unknown) => unknown;
};

function isThenable(value: unknown): value is Thenable {
    return typeof value === "object" && value !== null && typeof (value as Thenable).then === "function";
}

async function awaitObservedRedisResult<T>(
    pending: Promise<T> | Thenable<T>,
    observer: RedisCommandObserver,
    startedAt: number,
): Promise<T> {
    try {
        const resolved = await (pending instanceof Promise ? pending : Promise.resolve(pending as PromiseLike<T>));
        observer.ok(Date.now() - startedAt);
        return resolved;
    } catch (error) {
        observer.error(Date.now() - startedAt, error);
        throw error;
    }
}

export function instrumentRedisClient<TClient extends object>(client: TClient): TClient {
    const wrappedMethods = new Map<PropertyKey, unknown>();

    return new Proxy(client, {
        get(target, property, receiver) {
            const cached = wrappedMethods.get(property);
            if (cached !== undefined) {
                return cached;
            }
            const value = Reflect.get(target, property, receiver);
            if (typeof value !== "function") {
                return value;
            }

            const observer = createRedisCommandObserver(String(property));
            const fn = value as (...args: unknown[]) => unknown;
            const wrapped = (...args: unknown[]) => {
                const startedAt = Date.now();

                try {
                    let result: unknown;
                    switch (args.length) {
                        case 0:
                            result = fn.call(target);
                            break;
                        case 1:
                            result = fn.call(target, args[0]);
                            break;
                        case 2:
                            result = fn.call(target, args[0], args[1]);
                            break;
                        case 3:
                            result = fn.call(target, args[0], args[1], args[2]);
                            break;
                        default:
                            result = fn.apply(target, args);
                            break;
                    }
                    if (result instanceof Promise || isThenable(result)) {
                        return awaitObservedRedisResult(result, observer, startedAt);
                    }
                    observer.ok(Date.now() - startedAt);
                    return result;
                } catch (error) {
                    observer.error(Date.now() - startedAt, error);
                    throw error;
                }
            };

            wrappedMethods.set(property, wrapped);
            return wrapped;
        },
    });
}
