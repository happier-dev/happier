import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDirectPeerTransferRegistry } from './directPeerTransport';
import { createBufferTransferPayloadSource } from './transferPayloadSource';

afterEach(() => { vi.unstubAllEnvs(); });

describe('one copy with many files', () => {
  it('takes one place among the published transfers and only ever serves its own files', async () => {
    vi.stubEnv('HAPPIER_MACHINE_TRANSFER_DIRECT_PEER_PUBLISHED_TRANSFER_REGISTRY_MAX_ENTRIES', '2');
    const files = new Map(Array.from({ length: 5 }, (_, index) => [`copy:file:${index}`, Buffer.from(`file ${index}`)] as const));
    const released: string[] = [];
    let nowMs = 1_000;
    const registry = createDirectPeerTransferRegistry({ advertisedPort: 46001, now: () => nowMs });
    const publishCopy = () => registry.publishTransfer({ transferId: 'copy', payload: Buffer.from('list'), onDemandScope: {
      allowTransferId: transferId => files.has(transferId), maxResolvedTransfers: files.size,
      resolvePayloadSourceOnOpen: async ({ transferId }) => ({ ...createBufferTransferPayloadSource(files.get(transferId)!),
        dispose: () => { released.push(transferId); } }),
    } });
    const copy = publishCopy();
    const fetchFile = async (transferId: string, transferToken = copy.transferToken) => {
      const lookup = { transferId, transferToken };
      await registry.resolveOnDemandTransferOnOpen({ ...lookup, requestBody: undefined });
      const source = registry.readPublishedTransfer(lookup)?.payloadSource;
      return source?.kind === 'buffer' ? source.payload.toString() : null;
    };

    for (const [transferId, bytes] of files) expect(await fetchFile(transferId)).toBe(bytes.toString());
    expect(registry.countPublishedTransfers()).toBe(1);

    // The places are for separate transfers, as before.
    const other = registry.publishTransfer({ transferId: 'other', payload: Buffer.from('other') });
    expect(() => registry.publishTransfer({ transferId: 'third', payload: Buffer.from('third') })).toThrow('registry is full');

    expect(await fetchFile('copy:file:not-on-the-list')).toBeNull();
    expect(await fetchFile('copy:file:0', other.transferToken)).toBeNull();
    expect(registry.readPublishedTransfer({ transferId: 'other', transferToken: copy.transferToken })).toBeNull();

    registry.clearPublishedTransfer('copy');
    await vi.waitFor(() => expect(released.sort()).toEqual([...files.keys()]));
    expect(await fetchFile('copy:file:0')).toBeNull();
    expect(await fetchFile('copy:file:not-on-the-list')).toBeNull();

    const expiring = publishCopy();
    expect(await fetchFile('copy:file:1', expiring.transferToken)).toBe('file 1');
    nowMs = expiring.expiresAt;
    expect(registry.readPublishedTransfer({ transferId: 'copy:file:1', transferToken: expiring.transferToken })).toBeNull();
    expect(await fetchFile('copy:file:1', expiring.transferToken)).toBeNull();
    await registry.dispose();
  });
});
