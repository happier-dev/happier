import { randomInt } from 'node:crypto';
import { createServer as createNetServer } from 'node:net';

/**
 * Finds a free loopback port. A caller can bind it minutes later, after a build, so it comes from
 * below the range the system gives to outgoing connections, where another process could take it.
 */
export async function reserveAvailablePort(): Promise<number> {
  for (;;) {
    const port = randomInt(20_000, 32_768);
    if (await canListen(port)) return port;
  }
}

function canListen(port: number): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    const probe = createNetServer();
    probe.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE' || error.code === 'EACCES') resolve(false);
      else reject(error);
    });
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}
