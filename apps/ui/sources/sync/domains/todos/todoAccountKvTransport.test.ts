import { describe, expect, it, vi } from 'vitest';
import { executeInternalTaskAction } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { TODO_LABEL_CATALOG_KEY_V1 } from '@happier-dev/protocol/todos/todoLabelColoursV1';
import { encodeBase64StoredJsonContentEnvelope } from '@/sync/encryption/base64StoredJsonContent';
import type { ServerFetch } from '@/sync/http/client';
import { createTodoAccountKvTransport } from './todoAccountKvTransport';
import { TODO_INDEX_KEY } from './todoStoredContent';

const TOKEN = `header.${Buffer.from(JSON.stringify({ sub: 'todo-account' })).toString('base64url')}.signature`;

describe('createTodoAccountKvTransport', () => {
  it('takes an issue on a token-only Account, reopens it, and names its holder to a second claimant', async () => {
    type Row = { key: string; version: number; value: string };
    const rows = new Map<string, Row>();
    const request: ServerFetch = async (path, init) => {
      if (path === '/v1/account/encryption/currentness') {
        return Response.json({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0 });
      }
      if (path === '/v1/kv/bulk') {
        const { keys } = JSON.parse(String(init?.body)) as { keys: string[] };
        return Response.json({ values: keys.flatMap(key => rows.get(key) ?? []) });
      }
      if (path.startsWith('/v1/kv?')) return Response.json({ items: [...rows.values()] });
      if (path === '/v1/kv' && init?.method === 'POST') {
        const { mutations } = JSON.parse(String(init.body)) as { mutations: Row[] };
        const results = mutations.map(row => {
          expect(row.version).toBe(rows.get(row.key)?.version ?? -1);
          const saved = { ...row, version: row.version + 1 };
          rows.set(row.key, saved);
          return { key: saved.key, version: saved.version };
        });
        return Response.json({ success: true, results });
      }
      throw new Error(`Unexpected request ${path}`);
    };
    const port = () => createTodoAccountKvTransport({ credentials: { token: TOKEN }, request, requireCurrent() {} });
    const about = { source: { pluginId: 'happier.github', localId: 'tracker' },
      kindId: 'issue', collisionScope: 'github-connection', entryId: 'outside-issue' };
    const execute = (actionId: 'tasks.internal.create' | 'tasks.internal.read', input: unknown) =>
      executeInternalTaskAction({ actionId, input, port: port(), requireCurrent() {}, createId: () => 'task-a',
        scope: { serverId: 'home', accountId: 'todo-account' } });
    const take = (sessionId: string) => execute('tasks.internal.create', {
      fields: { title: 'Fix the issue', about }, claim: { kind: 'take', takeKey: sessionId, attemptBinding: { sessionId } },
    });
    const claim = { id: 'task-a', about, attemptBinding: { sessionId: 'winner' } };
    expect(await take('winner')).toMatchObject({ status: 'applied', todo: claim });
    expect(await execute('tasks.internal.read', { taskId: 'task-a' })).toMatchObject({ status: 'applied', todo: claim });
    expect(await take('loser')).toMatchObject({ status: 'task_claimed', task: { taskId: 'task-a', ownerAccountId: 'todo-account' },
      holder: { sessionId: 'winner' } });
    expect([...rows.keys()]).toEqual(['todo.task-a', 'todo.index']);
  });

  it.each([2, 101])('reads %i exact keys across KV bulk requests, including absent rows', async keyCount => {
    const bulkCalls: string[][] = [];
    const keys = [TODO_LABEL_CATALOG_KEY_V1,
      ...Array.from({ length: keyCount - 2 }, (_, index) => `todo.missing-${index}`), TODO_INDEX_KEY];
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
          values: parsed.keys?.includes(TODO_INDEX_KEY) ? [{
            key: TODO_INDEX_KEY,
            version: 4,
            value: encodeBase64StoredJsonContentEnvelope({
              t: 'plain',
              v: { undoneOrder: ['task-1'], completedOrder: [] },
            }),
          }] : [],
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
    const rows = await transport.readMany!(keys);

    expect(bulkCalls).toEqual(keyCount === 2 ? [keys] : [keys.slice(0, 100), keys.slice(100)]);
    expect(rows.size).toBe(keyCount);
    expect(rows.get(TODO_LABEL_CATALOG_KEY_V1)).toEqual({ value: null, version: -1 });
    expect(rows.get(TODO_INDEX_KEY)).toEqual({
      value: { undoneOrder: ['task-1'], completedOrder: [] },
      version: 4,
    });
  });

  it.each(['current', 'legacy'] as const)('sends a 258-key Save in one request to a %s Home', async (home) => {
    const writes: Array<Array<{ key: string; version: number; value: string }>> = [];
    const tasks = Array.from({ length: 256 }, (_, index) => ({ id: `task-${index}`, title: `Step ${index + 1}` }));
    const request: ServerFetch = async (path, init) => {
      if (path === '/v1/account/encryption/currentness') {
        return Response.json({
          mode: 'plain',
          version: 1,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
          updatedAt: 0,
        });
      }
      if (path === '/v1/kv/bulk') return Response.json({ values: [] });
      if (path === '/v1/kv' && init?.method === 'POST') {
        const { mutations } = JSON.parse(String(init.body)) as { mutations: (typeof writes)[number] };
        writes.push(mutations);
        if (home === 'legacy') return Response.json({ error: 'invalid-params' }, { status: 400 });
        return Response.json({ success: true, results: mutations.map(({ key, version }) => ({ key, version: version + 1 })) });
      }
      throw new Error(`Unexpected request: ${path}`);
    };
    const requireCurrent = () => {};
    const port = createTodoAccountKvTransport({ credentials: { token: TOKEN }, request, requireCurrent });
    const result = await executeInternalTaskAction({
      actionId: 'tasks.internal.create',
      input: { plan: { source: { kind: 'plan_run', id: 'run' }, sessionId: 'lead', tasks } },
      scope: { serverId: 'home', accountId: 'todo-account' },
      port,
      requireCurrent,
      createId: () => 'unused',
    });

    expect(writes.map(mutations => mutations.length)).toEqual([258]);
    expect(new Set(writes[0]?.map(({ key }) => key)).size).toBe(258);
    expect(writes[0]?.find(({ key }) => key === TODO_INDEX_KEY)).toMatchObject({ version: -1 });
    if (home === 'legacy') {
      expect(result).toEqual({ status: 'refused', reason: 'account_kv_home_update_required' });
    } else {
      expect(result).toMatchObject({ status: 'plan_applied', tasks: expect.arrayContaining([expect.objectContaining({ planTaskId: 'task-255' })]) });
    }
  });
});
