import { EventEmitter } from "node:events";

/** The Redis connection a worker opens for its wakes: it becomes ready, and its subscriptions succeed. */
export function createWakeSubscriberConnection() {
    const connection = Object.assign(new EventEmitter(), {
        status: "ready",
        subscribe: async () => 1,
        unsubscribe: async () => 1,
        disconnect() {},
    });
    setImmediate(() => connection.emit("ready"));
    return connection;
}
