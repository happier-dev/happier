// The declared package's physical entry: Bun maps a bare `undici` to a builtin whose
// Agent has no destroy and whose request ignores the dispatcher and its timeouts.
// Loaded lazily on first HTTP exchange so cold `import('@happier-dev/sdk')` does not
// eagerly parse ~95 undici modules before a client sends a request.
import type { HttpExchange } from './httpExchange.js';

type UndiciRuntime = Pick<typeof import('undici/index.js').default, 'Agent' | 'request'>;

let undiciModulePromise: Promise<UndiciRuntime> | undefined;

function loadUndiciModule(): Promise<UndiciRuntime> {
  if (!undiciModulePromise) {
    // The CommonJS default is also preserved by the split ESM source runtime.
    undiciModulePromise = import('undici/index.js').then(({ default: undici }) => undici);
  }
  return undiciModulePromise;
}

export function createHttpExchange(): HttpExchange {
  let statePromise: Promise<Readonly<{
    dispatcher: InstanceType<UndiciRuntime['Agent']>;
    request: UndiciRuntime['request'];
  }>> | undefined;
  let closed = false;

  const ensureOpen = () => {
    statePromise ??= loadUndiciModule().then(({ Agent, request }) => {
      const dispatcher = new Agent();
      if (closed) {
        void dispatcher.destroy();
      }
      return { dispatcher, request };
    });
    return statePromise;
  };

  return {
    request: async (url, options) => {
      const { dispatcher, request } = await ensureOpen();
      return await request(url, {
        ...options,
        dispatcher,
        // A valid Session Action can outlast Node fetch's hidden header deadline.
        // Caller cancellation remains the SDK deadline.
        headersTimeout: 0,
      });
    },
    close: async () => {
      closed = true;
      if (!statePromise) return;
      const { dispatcher } = await statePromise;
      await dispatcher.destroy();
    },
  };
}
