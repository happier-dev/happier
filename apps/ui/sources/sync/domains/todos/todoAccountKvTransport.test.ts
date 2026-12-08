import { describe, expect, it, vi } from 'vitest';
import { TODO_LABEL_CATALOG_KEY_V1 } from '@happier-dev/protocol/todos/todoLabelColoursV1';
import { encodeBase64StoredJsonContentEnvelope } from '@/sync/encryption/base64StoredJsonContent';
import type { ServerFetch } from '@/sync/http/client';
import { createTodoAccountKvTransport } from './todoAccountKvTransport';
import { TODO_INDEX_KEY } from './todoStoredContent';

const TOKEN = `header.${Buffer.from(JSON.stringify({ sub: 'todo-account' })).toString('base64url')}.signature`;

describe('createTodoAccountKvTransport', () => {
  it('batches readMany into one POST /v1/kv/bulk request and opens present and absent rows', async () => {
    const bulkCalls: string[][] = [];
    const request: ServerFetch = vi.fn(async (path, init) => {
      if (path === '/v1/account/encryption/currentness') {
        return Response.json({
          mode: 'plain',
          version: 1,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
          updatedAt: 0,
        });
      }
      if (path === '/v1/kv/bulk') {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { keys?: string[] };
        bulkCalls.push(parsed.keys ?? []);
        return Response.json({
          values: [{
            key: TODO_INDEX_KEY,
            version: 4,
            value: encodeBase64StoredJsonContentEnvelope({
              t: 'plain',
              v: { undoneOrder: ['task-1'], completedOrder: [] },
            }),
          }],
        });
      }
      return Response.json({ error: 'not_found' }, { status: 404 });
    });

    const transport = createTodoAccountKvTransport({
      credentials: { token: TOKEN },
      request,
      requireCurrent() {},
    });

    expect(typeof transport.readMany).toBe('function');
    const rows = await transport.readMany!([TODO_LABEL_CATALOG_KEY_V1, TODO_INDEX_KEY]);

    expect(bulkCalls).toEqual([[TODO_LABEL_CATALOG_KEY_V1, TODO_INDEX_KEY]]);
    expect(rows.get(TODO_LABEL_CATALOG_KEY_V1)).toEqual({ value: null, version: -1 });
    expect(rows.get(TODO_INDEX_KEY)).toEqual({
      value: { undoneOrder: ['task-1'], completedOrder: [] },
      version: 4,
    });
  });
});
