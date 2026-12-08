/**
 * Lazy undici for runtime paths that must not pay its load cost at startup.
 *
 * The shipped bundle wraps undici as CommonJS, so a bundled `import('undici')` exposes
 * only `default`; Node source also exposes named exports. `default` carries every export
 * in both shapes, and a named export wins when a runtime provides one.
 *
 * The specifier names the declared package's physical entry. Bun maps a bare `undici`
 * to its builtin even when this package is installed; that builtin's Agent has no
 * close/destroy and its fetch ignores the dispatcher (socket path, timeouts, connector).
 * Bundlers inline the same file, and Node resolves it identically (undici has no
 * `exports` map).
 */
async function importUndici() {
  const namespace = await import('undici/index.js');
  return { ...namespace.default, ...namespace };
}

// Share one in-flight/resolved import per module instance so concurrent requests
// never re-enter dynamic import (which also avoids Vitest's shared-callstack mock
// bypass on concurrent `import()` calls) and don't re-spread the module per request.
let loadedUndici: Promise<Awaited<ReturnType<typeof importUndici>>> | undefined;

export function loadUndici(): Promise<Awaited<ReturnType<typeof importUndici>>> {
  return loadedUndici ??= importUndici().catch((error) => {
    loadedUndici = undefined;
    throw error;
  });
}
