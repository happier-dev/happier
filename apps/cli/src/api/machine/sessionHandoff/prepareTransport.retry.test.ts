import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { createDirectPeerTransferApp, createDirectPeerTransferRegistry, requestDirectPeerTransferToFile } from '../../../machines/transfer/directPeerTransport';
import { createFileTransferPayloadSource } from '../../../machines/transfer/transferPayloadSource';
import { writeSessionHandoffAgentBundleArtifact } from '../../../session/handoff/agentBundle/file';

// A handoff's bytes only travel over a connection both computers were admitted to.
const envelope = { format: 'finite_manifest_v1', admission: { homeId: 'home', accountId: 'account', grantId: 'handoff-grant' } } as const;

describe('prepared HTTP transfer recovery for handoff bytes', () => {
  it.each(['protocol', 'reset', 'persistent-reset'] as const)(
    'lets the prepared HTTP transport own %s with a real encrypted payload', async mode => {
      const directory = await mkdtemp(join(tmpdir(), 'happier-handoff-retry-'));
      const destinationPath = join(directory, 'bundle');
      const sourcePath = join(directory, 'source');
      const artifact = await writeSessionHandoffAgentBundleArtifact({
        agentBundle: { agentId: 'claude', remoteSessionId: 'retry-session' }, filePath: sourcePath,
      });
      const payloadSource = createFileTransferPayloadSource({ filePath: sourcePath, ...artifact });
      const { sizeBytes, manifestHash } = payloadSource;
      if (sizeBytes === undefined || manifestHash === undefined) throw new Error('Agent bundle payload must publish size and manifest hash');
      const transferId = 'handoff-retry';
      const registry = createDirectPeerTransferRegistry({ advertisedPort: 46001 });
      const publication = registry.publishTransfer({ transferId, payloadSource });
      const app = createDirectPeerTransferApp({ readPublishedTransfer: registry.readPublishedTransfer, readTransferEnvelope: () => envelope });
      let opens = 0;
      let reset = false;
      // Only the network boundary is replaced; requests reach the real app,
      // schemas, encryption, retry, and file sink.
      const fetchFn: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith('/open')) {
          opens += 1;
          if (mode === 'protocol') return new Response('{}', { headers: { 'content-type': 'application/json' } });
        }
        const response = await app.inject({
          method: init?.method === 'POST' ? 'POST' : 'GET',
          url: url.pathname,
          headers: Object.fromEntries(new Headers(init?.headers).entries()),
        });
        if (url.pathname.includes('/chunks/') && (mode === 'persistent-reset' || !reset)) {
          reset = true;
          // Native fetch on a socket closed after headers reports exactly this
          // TypeError/cause code (reproduced with a local HTTP server).
          let bodyStarted = false;
          const body = new ReadableStream<Uint8Array>({ pull(controller) {
            if (!bodyStarted) {
              bodyStarted = true;
              controller.enqueue(new TextEncoder().encode('{'));
            } else {
              controller.error(new TypeError('terminated', { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) }));
            }
          } });
          return new Response(body, { headers: { 'content-type': 'application/json' } });
        }
        return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
      };
      try {
        const result = requestDirectPeerTransferToFile({ transferId, envelope, endpointCandidates: publication.endpointCandidates,
          destinationPath, expectedSizeBytes: sizeBytes, expectedManifestHash: manifestHash, fetchFn });
        if (mode === 'protocol') {
          await expect(result).rejects.toThrow('Invalid direct peer transfer response');
          expect(opens).toBe(1);
        } else if (mode === 'persistent-reset') {
          await expect(result).rejects.toMatchObject({ cause: { code: 'UND_ERR_SOCKET' } });
          await expect(readFile(destinationPath)).rejects.toMatchObject({ code: 'ENOENT' });
          expect(opens).toBe(3);
        } else {
          await result;
          expect(opens).toBe(2);
          expect((await readFile(destinationPath)).length).toBe(payloadSource.sizeBytes);
        }
      } finally {
        await app.close();
        await payloadSource.dispose?.();
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
});
