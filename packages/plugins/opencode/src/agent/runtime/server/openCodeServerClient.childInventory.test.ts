import { expect, it } from 'vitest';

import { createOpenCodeServerClient } from './openCodeServerClient.js';
import { createOpenCodeServerTransport } from './transport.js';

it('reconciles V2 descendants when one child disappears from the inventory', async () => {
  const parent = { id: 'child', parentID: 'root' };
  const helper = { id: 'nested', parentID: parent.id };
  const transport = createOpenCodeServerTransport({ managedService: {
    async request({ pathAndQuery }) {
      const url = new URL(pathAndQuery, 'http://opencode.fixture');
      let response: Response;
      if (url.pathname === '/api/session/active') {
        response = Response.json({ data: { nested: { type: 'running' }, foreign: { type: 'running' } } });
      } else if (url.pathname === '/api/session/child/message') {
        response = Response.json({ data: [
          { id: 'idle', type: 'idle', outcome: 'succeeded', time: { created: 12 } },
        ], cursor: {} });
      } else if (url.pathname === '/api/session/missing/message') {
        response = new Response('', { status: 404 });
      } else if (url.searchParams.get('cursor') === 'next') {
        response = Response.json({ data: [parent, { id: 'foreign', parentID: 'another-root' }], cursor: {} });
      } else if (url.pathname === '/api/session') {
        response = Response.json({ data: [helper, { id: 'missing', parentID: parent.id }], cursor: { next: 'next' } });
      } else {
        throw new Error(`Unexpected OpenCode request: ${pathAndQuery}`);
      }
      return { ok: response.ok, status: response.status, statusText: response.statusText,
        headers: Object.fromEntries(response.headers.entries()), body: response.body };
    },
  } });
  const client = createOpenCodeServerClient({ transport, dialect: 'v2', directory: '/repo' });

  await expect(client.sessionChildInventory({ parentSessionId: 'root' })).resolves.toEqual([
    { info: parent, status: 'completed' },
    { info: helper, status: 'running' },
  ]);
});
