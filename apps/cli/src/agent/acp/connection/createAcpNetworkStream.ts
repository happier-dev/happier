import type { AnyMessage, Stream } from '@agentclientprotocol/sdk/unstable';
import { createConnection } from 'node:net';

import { createAcpNdJsonStream } from '../createAcpNdJsonStream';
import { nodeToWebStreams } from '../nodeToWebStreams';
import type { AcpRawIoCapture } from './resolveAcpRawIoCapture';

export type AcpBackendNetworkTransport =
  | Readonly<{
      kind: 'webSocket';
      url: string;
      headers?: Readonly<Record<string, string>>;
    }>
  | Readonly<{
      kind: 'tcp';
      host: string;
      port: number;
    }>;

export type AcpNetworkStream = Stream & Readonly<{
  closeTransport(): void;
}>;

function createLazyWebSocketAcpStream(
  transport: Extract<AcpBackendNetworkTransport, { kind: 'webSocket' }>,
  onMessageWritten: (message: AnyMessage) => void,
): AcpNetworkStream {
  let innerPromise: Promise<Stream> | null = null;
  const getInner = (): Promise<Stream> => {
    if (!innerPromise) {
      innerPromise = Promise.all([
        import('@agentclientprotocol/sdk/experimental/ws-client'),
        import('ws'),
      ]).then(([{ createWebSocketStream }, { WebSocket }]) =>
        createWebSocketStream(transport.url, {
          WebSocket,
          ...(transport.headers ? { headers: { ...transport.headers } } : {}),
        }),
      );
      // Avoid unhandled rejection before the stream reader/writer observes the failure.
      void innerPromise.catch(() => {});
    }
    return innerPromise;
  };
  // Preserve eager connection start once a WebSocket transport is actually constructed.
  void getInner();

  let reader: ReadableStreamDefaultReader<AnyMessage> | null = null;
  const readable = new ReadableStream<AnyMessage>({
    async pull(controller) {
      if (!reader) {
        reader = (await getInner()).readable.getReader();
      }
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
      } else {
        controller.enqueue(value);
      }
    },
    async cancel(reason) {
      if (reader) {
        await reader.cancel(reason);
      } else if (innerPromise) {
        await (await innerPromise).readable.cancel(reason);
      }
    },
  });

  const writable = new WritableStream<AnyMessage>({
    async write(message) {
      const inner = await getInner();
      const writer = inner.writable.getWriter();
      try {
        await writer.write(message);
        onMessageWritten(message);
      } finally {
        writer.releaseLock();
      }
    },
    async close() {
      if (!innerPromise) return;
      await (await innerPromise).writable.close();
    },
    async abort(reason) {
      if (!innerPromise) return;
      await (await innerPromise).writable.abort(reason);
    },
  });

  return {
    readable,
    writable,
    // The SDK-owned WebSocket stream closes its socket with the connection.
    closeTransport() {},
  };
}

export function createAcpNetworkStream(
  transport: AcpBackendNetworkTransport,
  options: AcpRawIoCapture & Readonly<{ onMessageWritten: (message: AnyMessage) => void }>,
): AcpNetworkStream {
  if (transport.kind === 'webSocket') {
    return createLazyWebSocketAcpStream(transport, options.onMessageWritten);
  }

  const socket = createConnection({ host: transport.host, port: transport.port });
  const streams = nodeToWebStreams(socket, socket, options.bytesDirectory);
  return Object.assign(createAcpNdJsonStream(streams.writable, streams.readable, options), {
    closeTransport() {
      socket.destroy();
    },
  });
}
