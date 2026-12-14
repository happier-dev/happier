/**
 * A long-lived consumer created before an offline runner reconnects must not keep the offline stub.
 * The view reads the current session on every access. Properties a consumer assigns onto the view
 * (for example the runner MCP context accessors) stay on the view across a swap. Listeners added
 * with `on` stay with the session that was current when they were added.
 */
export function createCurrentSessionView<TSession extends object>(getSession: () => TSession): TSession {
    const assigned = {} as TSession;
    return new Proxy(assigned, {
        get(target, key) {
            if (Reflect.has(target, key)) return Reflect.get(target, key);
            const session = getSession();
            const value: unknown = Reflect.get(session, key, session);
            return typeof value === 'function' ? value.bind(session) : value;
        },
        has(target, key) {
            return Reflect.has(target, key) || Reflect.has(getSession(), key);
        },
    });
}
