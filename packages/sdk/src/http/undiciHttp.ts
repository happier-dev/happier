// The declared package's physical entry: Bun maps a bare `undici` to a builtin whose
// Agent has no destroy and whose request ignores the dispatcher and its timeouts.
// Loaded lazily on first HTTP exchange so cold `import('@happier-dev/sdk')` does not
// eagerly parse ~95 undici modules before a client sends a request.
import type { HttpExchange } from './httpExchange.js';
import type { Dispatcher } from 'undici/index.js';
import { createHttpExchange as createFetchHttpExchange } from './fetchHttp.js';

type UndiciRuntime = Pick<typeof import('undici/index.js').default, 'Agent' | 'interceptors' | 'request'>;

let undiciModulePromise: Promise<UndiciRuntime> | undefined;

function loadUndiciModule(): Promise<UndiciRuntime> {
  if (!undiciModulePromise) {
    // The CommonJS default is also preserved by the split ESM source runtime.
    undiciModulePromise = import('undici/index.js').then(({ default: undici }) => undici);
  }
  return undiciModulePromise;
}

export function createHttpExchange(scopedFetch?: Parameters<typeof createFetchHttpExchange>[0]): HttpExchange {
  if (scopedFetch) return createFetchHttpExchange(scopedFetch);
  let statePromise: Promise<Readonly<{
    dispatcher: Dispatcher;
    request: UndiciRuntime['request'];
  }>> | undefined;
  let closed = false;

  const ensureOpen = () => {
    statePromise ??= loadUndiciModule().then(({ Agent, interceptors, request }) => {
      // The shared response reader counts decoded bytes. Error bodies also carry typed JSON.
      const dispatcher = new Agent().compose(interceptors.decompress({ skipErrorResponses: false }));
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
        headers: { ...options.headers, 'accept-encoding': 'gzip' },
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
