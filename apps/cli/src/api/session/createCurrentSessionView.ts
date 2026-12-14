/**
 * A long-lived consumer created before an offline runner reconnects must not keep the offline stub.
 * The view reads the runner's current session on every access, so the runner's own session swap
 * is the only binding. Listeners registered through `on` stay with the session that was current
 * when they were added.
 */
export function createCurrentSessionView<TSession extends object>(getSession: () => TSession): TSession {
    return new Proxy({} as TSession, {
        get(_target, key) {
            const session = getSession();
            const value: unknown = Reflect.get(session, key, session);
            return typeof value === 'function' ? value.bind(session) : value;
        },
        has(_target, key) {
            return Reflect.has(getSession(), key);
        },
    });
}
