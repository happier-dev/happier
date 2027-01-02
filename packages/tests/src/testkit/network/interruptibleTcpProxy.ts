import { createConnection, createServer, type Socket } from 'node:net';

function forward(source: Socket, destination: Socket, latencyMs: number): () => void {
  if (latencyMs === 0) {
    source.pipe(destination);
    return () => { source.unpipe(destination); };
  }

  const queue: { dueAt: number; chunk: Buffer | null }[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let blocked = false;
  function schedule() {
    if (timer || blocked || queue.length === 0) return;
    timer = setTimeout(flush, Math.ceil(queue[0].dueAt - performance.now()));
  }
  function flush() {
    timer = undefined;
    while (queue.length && queue[0].dueAt <= performance.now()) {
      const row = queue.shift()!;
      if (row.chunk === null) {
        destination.end();
        return;
      }
      if (!destination.write(row.chunk)) {
        blocked = true;
        source.pause();
        return;
      }
    }
    schedule();
  }
  function enqueue(chunk: Buffer | null) {
    queue.push({ dueAt: performance.now() + latencyMs, chunk });
    schedule();
  }
  function end() { enqueue(null); }
  function drain() {
    blocked = false;
    source.resume();
    schedule();
  }
  source.on('data', enqueue);
  source.once('end', end);
  destination.on('drain', drain);
  return () => {
    clearTimeout(timer);
    queue.length = 0;
    source.off('data', enqueue);
    source.off('end', end);
    destination.off('drain', drain);
  };
}

/** A real network boundary: only clients using this endpoint lose connectivity. */
export async function startInterruptibleTcpProxy(upstreamUrl: string, { latencyMs = 0, onUnansweredFeatures }: { latencyMs?: number; onUnansweredFeatures?: () => void } = {}) {
  const upstream = new URL(upstreamUrl);
  if (!Number.isSafeInteger(latencyMs) || latencyMs < 0 || latencyMs > 2 ** 31 - 1) {
    throw new Error('TCP latency must fit a nonnegative Node timer delay');
  }
  const connections = new Set<{ close: () => void; blackhole: () => boolean }>();
  let interrupted = false;
  let silent = false;
  const server = createServer({ allowHalfOpen: true }, (downstream) => {
    if (interrupted) {
      downstream.destroy();
      return;
    }
    const outgoing = createConnection({ host: upstream.hostname, port: Number(upstream.port), allowHalfOpen: true });
    const stopUp = forward(downstream, outgoing, latencyMs);
    const stopDown = forward(outgoing, downstream, latencyMs);
    let blackholed = false;
    const stopForwarding = () => { stopUp(); stopDown(); };
    const close = () => {
      connections.delete(connection);
      stopForwarding();
      downstream.destroy();
      outgoing.destroy();
    };
    const connection = {
      close,
      blackhole() {
        if (blackholed || downstream.destroyed || downstream.readableEnded || downstream.writableEnded) return false;
        blackholed = true;
        stopForwarding();
        if (onUnansweredFeatures) {
          downstream.once('data', chunk => {
            if (chunk.toString('ascii', 0, 32).startsWith('GET /v1/features')) {
              downstream.once('end', onUnansweredFeatures);
            }
          });
        }
        downstream.once('end', close);
        downstream.resume();
        outgoing.destroy();
        return true;
      },
    };
    connections.add(connection);
    function onClose(socket: Socket) {
      if ((downstream.destroyed && outgoing.destroyed) || !socket.readableEnded || !socket.writableFinished) close();
    }
    downstream.once('error', close);
    outgoing.once('error', () => { if (!blackholed) close(); });
    downstream.once('close', () => onClose(downstream));
    outgoing.once('close', () => { if (!blackholed) onClose(outgoing); });
    if (silent) connection.blackhole();
  });
  const listen = (port: number) => new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const unbind = () => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
  await listen(0);
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('TCP proxy did not bind a port');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    interrupt() {
      interrupted = true;
      for (const connection of connections) connection.close();
    },
    silence() {
      silent = true;
      for (const connection of connections) connection.close();
    },
    resume() {
      if (silent) for (const connection of connections) connection.close();
      interrupted = silent = false;
    },
    /** Unbind the client endpoint so fresh TCP connections receive ECONNREFUSED. */
    async refuse() {
      interrupted = true;
      const count = connections.size;
      for (const connection of connections) connection.close();
      await unbind();
      return count;
    },
    async listenAgain() {
      await listen(address.port);
      interrupted = false;
    },
    blackhole() {
      let count = 0;
      for (const connection of connections) if (connection.blackhole()) count++;
      return count;
    },
    async close() {
      interrupted = true;
      for (const connection of connections) connection.close();
      if (server.listening) await unbind();
    },
  };
}
