import { describe, expect, it, vi } from 'vitest';
import { createWorkflowAccountRunActionOwner } from './workflowRunActions.js';
import { WorkflowDefinitionV1Schema } from '../../workflows/workflowV1.js';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '../../crypto/accountScopedCipher.js';
import { workflowReadsPreviousRoundOutcomes } from './workflowRoundContext.js';

const definition = WorkflowDefinitionV1Schema.parse({
  version: 1,
  defaults: {},
  blocks: [{ kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'hi' } } }],
});

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('workflowRunActions perf contracts (W2-09 + W2-16#3)', () => {
  it('preserves outcome demand from whole-context consumers and nested operands', () => {
    const context = { kind: 'input' as const, name: 'previousRoundContext' };
    const outcomes = { ...context, path: ['outcomes'] };
    const review = { kind: 'action' as const, id: 'prepare', actionId: 'review.prepare_round',
      input: { previousRoundContext: context } };
    const parse = (blocks: unknown[]) => WorkflowDefinitionV1Schema.parse({
      version: 1, blocks, inputs: [{ name: context.name, valueType: 'json', required: false }],
    });
    expect(workflowReadsPreviousRoundOutcomes([parse([review])])).toBe(false);
    expect(workflowReadsPreviousRoundOutcomes([parse([{ ...review,
      input: { previousRoundContext: outcomes } }])])).toBe(true);
    expect(workflowReadsPreviousRoundOutcomes([parse([{ ...review, actionId: 'other.consume' }])])).toBe(true);
    expect(workflowReadsPreviousRoundOutcomes([parse([{ kind: 'if', id: 'choose',
      when: { kind: 'exists', value: { ...context, path: ['state'] } },
      then: [{ ...review, input: { previousRoundContext: { kind: 'object', fields: { results: outcomes } } } }],
      otherwise: [],
    }])])).toBe(true);
    expect(workflowReadsPreviousRoundOutcomes([parse([review]), parse([{ ...review, actionId: 'child.consume' }])])).toBe(true);
  });

  it('workflow.run.start overlaps workspace admission, definition read, and materialization context and uses definitions.read for inline runs', async () => {
    const wsGate = deferred<void>();
    const defGate = deferred<void>();
    const matGate = deferred<void>();
    const started: string[] = [];

    const checkAllStarted = () => {
      if (started.length === 3) {
        wsGate.resolve();
        defGate.resolve();
        matGate.resolve();
      }
    };

    const definitionsGet = vi.fn(async () => {
      throw new Error('inline run must not call definitions.get (full child destinations) when definitions.read is available');
    });
    const definitionsRead = vi.fn(async () => {
      started.push('definition');
      checkAllStarted();
      await defGate.promise;
      return {
        definitionId: 'def-inline-1',
        revision: { headerVersion: 1, bodyVersion: 1 },
        definition,
        metadata: { title: 'Test' },
      };
    });

    const admitProjectWorkspace = vi.fn(async () => {
      started.push('workspace');
      checkAllStarted();
      await wsGate.promise;
      return { ok: true as const };
    });

    const resolveMaterializationContext = vi.fn(async () => {
      started.push('materialization');
      checkAllStarted();
      await matGate.promise;
      throw Object.assign(new Error('stop_after_parallel_barrier'), { code: 'stop_after_parallel_barrier' });
    });

    const actions = createWorkflowAccountRunActionOwner({
      definitions: { get: definitionsGet, read: definitionsRead } as never,
      storage: {
        execute: async () => { throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' }); },
      } as never,
      resolveAccountId: async () => 'acc-1',
      resolveEncryption: async () => ({
        kind: 'available' as const,
        witness: { mode: 'plain' as const, version: 1 as const, contentKeyFingerprint: null },
      }),
      randomBytes: length => new Uint8Array(length).fill(1),
      normalizeAbsolutePath: value => value,
      admitProjectWorkspace,
      resolveMaterializationContext,
    } as never);

    // If the 3 phases ran serially, the first gate would deadlock and time out!
    await expect(Promise.race([
      actions.execute({
        actionId: 'workflow.run.start',
        input: {
          runId: '11111111-1111-4111-8111-111111111111',
          source: { kind: 'inline', definition, sourceArtifactId: 'def-inline-1' },
          inputs: {},
        },
        context: {
          surface: 'ui',
          authority: 'present_user',
          actionCaller: { kind: 'host' },
          serverId: 'home',
          externalActionTarget: {
            kind: 'machine',
            machineId: 'machine-1',
            project: { machineId: 'machine-1', directory: '/repo' },
          },
        },
      } as never),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`waterfall_deadlock: only started [${started.join(',')}]`)), 500)),
    ])).rejects.toMatchObject({ code: 'stop_after_parallel_barrier' });

    expect(started).toHaveLength(3);
    expect(definitionsRead).toHaveBeenCalledTimes(1);
    expect(definitionsGet).toHaveBeenCalledTimes(0);
  });
});
