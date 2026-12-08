import { connect, createServer, type Socket } from 'node:net';

/** Supplies the capability that the native acceptor writes before forwarding HTTP. */
export async function startAdmittedTransferTcpProxy(resolveTarget: () => Promise<Readonly<{ port: number; localCapability?: string }>>) {
  const sockets = new Set<Socket>();
  const proxy = createServer(downstream => {
    sockets.add(downstream);
    downstream.once('close', () => sockets.delete(downstream));
    void resolveTarget().then(target => {
      if (downstream.destroyed) return;
      const upstream = connect(target.port, '127.0.0.1');
      sockets.add(upstream);
      upstream.once('close', () => sockets.delete(upstream));
      upstream.once('error', () => downstream.destroy());
      downstream.once('close', () => upstream.destroy());
      upstream.once('connect', () => {
        if (target.localCapability) upstream.write(target.localCapability, 'ascii');
        downstream.pipe(upstream).pipe(downstream);
      });
    }).catch(() => downstream.destroy());
    downstream.on('error', () => downstream.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    proxy.once('error', reject);
    proxy.listen(0, '127.0.0.1', resolve);
  });
  const address = proxy.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP tunnel');
  return {
    localPort: address.port,
    observedPath: 'direct' as const,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      if (proxy.listening) await new Promise<void>(resolve => proxy.close(() => resolve()));
    },
  };
}
