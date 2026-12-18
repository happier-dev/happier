import { createServer, request as httpRequest, type Server } from 'node:http';
import type { Socket } from 'node:net';
import { describe, expect, it, vi } from 'vitest';

import { createHomeCarrierOrigin } from './homeCarrierOrigin';

async function listen(server: Server): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const address = server.address();
      if (!address || typeof address === 'string') return reject(new Error('Missing fixture address'));
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

describe('Home carrier client lifetime', () => {
  it.each(['upload', 'waiting-response', 'partial-response'] as const)(
    'closes the upstream TCP socket when the client aborts during %s',
    async phase => {
      const sockets = new Set<Socket>();
      let stalledSocket: Socket | undefined;
      let upstreamClosed = false;
      let resetCode: string | undefined;
      let received!: () => void;
      const admitted = new Promise<void>(resolve => { received = resolve; });
      const upstream = createServer((request, response) => {
        request.resume();
        if (request.url === '/control') {
          response.end('healthy');
          return;
        }
        stalledSocket = request.socket;
        stalledSocket.once('close', () => { upstreamClosed = true; });
        if (phase === 'partial-response') {
          response.writeHead(200);
          response.write('partial');
        }
        received();
      });
      upstream.on('connection', socket => {
        sockets.add(socket);
        socket.on('error', (error: NodeJS.ErrnoException) => { resetCode = error.code; });
        socket.once('close', () => sockets.delete(socket));
      });
      const target = await listen(upstream);
      const carrier = await createHomeCarrierOrigin(target);
      const client = httpRequest(`${carrier.origin}/stall`, {
        method: phase === 'upload' ? 'POST' : 'GET',
        agent: false,
      });
      client.on('error', () => { /* An intentional abort resets this boundary. */ });
      try {
        // A complete inbound GET closes IncomingMessage normally; it must
        // still receive its response rather than be mistaken for an abort.
        const control = await new Promise<string>((resolve, reject) => {
          const request = httpRequest(`${carrier.origin}/control`, { agent: false }, response => {
            let body = '';
            response.setEncoding('utf8');
            response.on('data', chunk => { body += chunk; });
            response.on('end', () => resolve(body));
            response.on('error', reject);
          });
          request.on('error', reject);
          request.end();
        });
        expect(control).toBe('healthy');
        const responseStarted = new Promise<void>(resolve => {
          client.once('response', response => {
            response.on('error', () => { /* Intentional client-side disconnect. */ });
            response.resume();
            resolve();
          });
        });
        if (phase === 'upload') client.write('unfinished-request-body');
        else client.end();
        await admitted;
        expect(stalledSocket).toBeDefined();
        expect(upstreamClosed).toBe(false);
        if (phase === 'partial-response') await responseStarted;
        client.destroy();
        // Observe the upstream before carrier.release(): lease teardown must
        // not be what makes this assertion pass.
        await vi.waitFor(() => expect(upstreamClosed).toBe(true));
        expect(resetCode).toBe('ECONNRESET');
      } finally {
        client.destroy();
        await carrier.release();
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve, reject) => upstream.close(error => error ? reject(error) : resolve()));
      }
    },
  );
});
