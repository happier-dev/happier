import { describe, expect, it } from 'vitest';
import { createModalPreparationClient } from './preparation.js';

describe('machine-modal createModalPreparationClient.listBuilds concurrency cost contract', () => {
  it('fetches sandbox handles for a page concurrently instead of sequentially', async () => {
    let inFlight = 0;
    let peak = 0;
    let waiting = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let listCalls = 0;

    const client = createModalPreparationClient({
      apps: {} as never,
      images: {} as never,
      profile: { sandboxV2: true },
      cpClient: {
        async sandboxListV2() {
          listCalls += 1;
          if (listCalls > 1) return { sandboxes: [] };
          return {
            sandboxes: [
              { id: 'sb-1', createdAt: 300 },
              { id: 'sb-2', createdAt: 200 },
              { id: 'sb-3', createdAt: 100 },
            ],
          };
        },
      },
      sandboxes: {
        async fromId(id: string) {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          waiting += 1;
          if (waiting >= 3) release();
          await Promise.race([gate, new Promise<void>(resolve => setTimeout(resolve, 40))]);
          inFlight -= 1;
          return { sandboxId: id };
        },
      },
    } as never);

    const results: string[] = [];
    for await (const sb of client.listBuilds('app-1', 'op-1')) {
      results.push((sb as unknown as { sandboxId: string }).sandboxId);
    }

    expect(results).toEqual(['sb-1', 'sb-2', 'sb-3']);
    // BEFORE: peak === 1 (3 serial fromId RPCs); AFTER: peak === 3 (1 concurrent wave per page).
    expect(peak).toBe(3);
  });
});
