import { createRedisCommandObserver, type RedisCommandObserver } from "./redisMetrics";

type Thenable<T = unknown> = {
    then: (onfulfilled?: (value: T) => unknown, onrejected?: (reason: unknown) => unknown) => unknown;
};

function isThenable(value: unknown): value is Thenable {
    return typeof value === "object" && value !== null && typeof (value as Thenable).then === "function";
}

function observePendingRedisPromise<T>(
    pending: Promise<T>,
    observer: RedisCommandObserver,
    startedAt: number,
): Promise<T> {
    return pending.then(
        (resolved) => {
            observer.ok(Date.now() - startedAt);
            return resolved;
        },
        (error: unknown) => {
            observer.error(Date.now() - startedAt, error);
            throw error;
        },
    );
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
            const wrapped = function wrappedRedisMethod(
                a0?: unknown,
                a1?: unknown,
                a2?: unknown,
                a3?: unknown,
                a4?: unknown,
                a5?: unknown,
                a6?: unknown,
            ) {
                const startedAt = Date.now();
                const argCount = arguments.length;

                try {
                    let result: unknown;
                    switch (argCount) {
                        case 0:
                            result = fn.call(target);
                            break;
                        case 1:
                            result = fn.call(target, a0);
                            break;
                        case 2:
                            result = fn.call(target, a0, a1);
                            break;
                        case 3:
                            result = fn.call(target, a0, a1, a2);
                            break;
                        case 4:
                            result = fn.call(target, a0, a1, a2, a3);
                            break;
                        case 5:
                            result = fn.call(target, a0, a1, a2, a3, a4);
                            break;
                        case 6:
                            result = fn.call(target, a0, a1, a2, a3, a4, a5);
                            break;
                        case 7:
                            result = fn.call(target, a0, a1, a2, a3, a4, a5, a6);
                            break;
                        default:
                            result = fn.apply(target, arguments as unknown as unknown[]);
                            break;
                    }
                    if (result instanceof Promise) {
                        return observePendingRedisPromise(result, observer, startedAt);
                    }
                    if (isThenable(result)) {
                        return observePendingRedisPromise(Promise.resolve(result as PromiseLike<unknown>), observer, startedAt);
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
