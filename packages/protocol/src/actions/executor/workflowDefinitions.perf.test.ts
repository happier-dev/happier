import { describe, expect, it, vi } from 'vitest';
import { createWorkflowDefinitionActions } from './workflowDefinitions.js';
import { WorkflowDefinitionV1Schema } from '../../workflows/workflowV1.js';

const definition = WorkflowDefinitionV1Schema.parse({
  version: 1,
  defaults: {},
  blocks: [{ kind: 'action', id: 'step-1', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'hi' } } }],
});

const caller = { surface: 'ui' as const, authority: 'present_user' as const };

describe('workflowDefinitions perf contracts (W2-09)', () => {
  it('create issues 1 artifactStore.create and 0 pre-create artifactStore.read on a fresh UUID', async () => {
    const store = new Map<string, { artifactId: string; header: Record<string, unknown>; body: string; revision: { headerVersion: number; bodyVersion: number }; access: 'owner' }>();
    const read = vi.fn(async (artifactId: string) => store.get(artifactId) ?? null);
    const create = vi.fn(async (input: { artifactId: string; header: Record<string, unknown>; body: string }) => {
      if (store.has(input.artifactId)) throw Object.assign(new Error('conflict'), { code: 'conflict' });
      store.set(input.artifactId, { ...input, revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' });
      return { acknowledged: store.get(input.artifactId)! };
    });

    const actions = createWorkflowDefinitionActions({
      artifactStore: {
        read,
        create,
        update: vi.fn(async () => ({ ok: true as const })),
        list: vi.fn(async () => ({ items: [], nextCursor: undefined })),
        delete: vi.fn(async () => ({ ok: true as const })),
      },
    });

    const receipt = await actions.create({
      definitionId: 'wf-fresh-1',
      definition,
      metadata: { title: 'Fresh' },
    }, undefined, caller);

    expect(receipt.definitionId).toBe('wf-fresh-1');
    expect(create).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(0);
  });

  it('create rejoin on conflict reads artifactStore.read only once (not twice)', async () => {
    const store = new Map<string, { artifactId: string; header: Record<string, unknown>; body: string; revision: { headerVersion: number; bodyVersion: number }; access: 'owner' }>();
    const read = vi.fn(async (artifactId: string) => store.get(artifactId) ?? null);
    const create = vi.fn(async (input: { artifactId: string; header: Record<string, unknown>; body: string }) => {
      if (store.has(input.artifactId)) throw Object.assign(new Error('conflict'), { code: 'conflict' });
      store.set(input.artifactId, { ...input, revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' });
      return { acknowledged: store.get(input.artifactId)! };
    });

    const actions = createWorkflowDefinitionActions({
      artifactStore: {
        read,
        create,
        update: vi.fn(async () => ({ ok: true as const })),
        list: vi.fn(async () => ({ items: [], nextCursor: undefined })),
        delete: vi.fn(async () => ({ ok: true as const })),
      },
    });

    await actions.create({ definitionId: 'wf-dup-1', definition, metadata: { title: 'Dup' } }, undefined, caller);
    vi.clearAllMocks();

    const rejoined = await actions.create({ definitionId: 'wf-dup-1', definition, metadata: { title: 'Dup' } }, undefined, caller);
    expect(rejoined.definitionId).toBe('wf-dup-1');
    expect(create).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
