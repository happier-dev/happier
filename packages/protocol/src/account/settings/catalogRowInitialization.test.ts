import { describe, expect, it } from 'vitest';

import { resolveCatalogRowInitializationV1 } from './catalogRowInitialization.js';

describe('resolveCatalogRowInitializationV1', () => {
  it('publishes acknowledged updated receipts with one write and zero re-reads', async () => {
    let writes = 0;
    let rereads = 0;
    const outcome = await resolveCatalogRowInitializationV1({
      initialize: async () => {
        writes++;
        return { status: 'updated' as const, revision: 7 };
      },
      onUpdated: revision => ({ status: 'ready' as const, revision }),
      reread: async () => {
        rereads++;
        throw new Error('must not re-read acknowledged updated write');
      },
    });
    expect(outcome).toEqual({
      status: 'initialized',
      value: { status: 'ready', revision: 7 },
      receipt: { status: 'updated', revision: 7 },
    });
    expect(writes).toBe(1);
    expect(rereads).toBe(0);
  });

  it('re-reads the winner on conflict and on thrown transport uncertainty', async () => {
    let rereads = 0;
    const conflict = await resolveCatalogRowInitializationV1({
      initialize: async () => ({ status: 'conflict' as const, revision: 9 }),
      onUpdated: revision => ({ status: 'ready' as const, revision }),
      reread: async () => {
        rereads++;
        return { status: 'ready' as const, revision: 9 };
      },
    });
    expect(conflict).toEqual({
      status: 'reread',
      value: { status: 'ready', revision: 9 },
      receipt: { status: 'conflict', revision: 9 },
      threw: false,
    });
    expect(rereads).toBe(1);

    const uncertain = await resolveCatalogRowInitializationV1({
      initialize: async () => { throw new Error('network reset'); },
      onUpdated: revision => ({ status: 'ready' as const, revision }),
      reread: async () => {
        rereads++;
        return { status: 'ready' as const, revision: 10 };
      },
    });
    expect(uncertain).toEqual({
      status: 'reread',
      value: { status: 'ready', revision: 10 },
      receipt: undefined,
      threw: true,
    });
    expect(rereads).toBe(2);
  });
});
