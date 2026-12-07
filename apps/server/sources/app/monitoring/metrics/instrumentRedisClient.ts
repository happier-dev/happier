import { createRedisCommandObserver } from "./redisMetrics";

type Thenable<T = unknown> = {
    then: (onfulfilled?: (value: T) => unknown, onrejected?: (reason: unknown) => unknown) => unknown;
};

function isThenable(value: unknown): value is Thenable {
    return typeof value === "object" && value !== null && typeof (value as Thenable).then === "function";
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
            const wrapped = function (this: unknown) {
                const startedAt = Date.now();

                try {
                    const result = fn.apply(target, arguments as unknown as unknown[]);
                    if (result instanceof Promise) {
                        return result.then(
                            (resolved) => {
                                observer.ok(Date.now() - startedAt);
                                return resolved;
                            },
                            (error) => {
                                observer.error(Date.now() - startedAt, error);
                                throw error;
                            },
                        );
                    }
                    if (!isThenable(result)) {
                        observer.ok(Date.now() - startedAt);
                        return result;
                    }

                    return Promise.resolve(result).then(
                        (resolved) => {
                            observer.ok(Date.now() - startedAt);
                            return resolved;
                        },
                        (error) => {
                            observer.error(Date.now() - startedAt, error);
                            throw error;
                        },
                    );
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
