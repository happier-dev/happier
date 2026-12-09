import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

const costCounters = vi.hoisted(() => ({
  createStoredReadSchemaCalls: 0,
  goalControlFailureSafeParseCalls: 0,
  formatQualifiedPluginActionIdCalls: 0,
  parseQualifiedPluginActionIdCalls: 0,
}));

vi.mock('@happier-dev/protocol/json/storedReadSchema', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/protocol/json/storedReadSchema')>();
  return {
    ...actual,
    createStoredReadSchema: ((schema: Parameters<typeof actual.createStoredReadSchema>[0]) => {
      costCounters.createStoredReadSchemaCalls += 1;
      return actual.createStoredReadSchema(schema);
    }) as typeof actual.createStoredReadSchema,
  };
});

vi.mock('@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc')>();
  const trackedSchema = new Proxy(actual.SessionGoalControlFailureV1Schema, {
    get(target, prop, receiver) {
      if (prop === 'safeParse') {
        return (...args: Parameters<typeof actual.SessionGoalControlFailureV1Schema.safeParse>) => {
          costCounters.goalControlFailureSafeParseCalls += 1;
          return target.safeParse(...args);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return {
    ...actual,
    SessionGoalControlFailureV1Schema: trackedSchema,
  };
});

vi.mock('@happier-dev/protocol/plugins/actions/qualifiedActionId', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/protocol/plugins/actions/qualifiedActionId')>();
  return {
    ...actual,
    formatQualifiedPluginActionId: ((identity: Parameters<typeof actual.formatQualifiedPluginActionId>[0]) => {
      costCounters.formatQualifiedPluginActionIdCalls += 1;
      return actual.formatQualifiedPluginActionId(identity);
    }) as typeof actual.formatQualifiedPluginActionId,
    parseQualifiedPluginActionId: ((value: Parameters<typeof actual.parseQualifiedPluginActionId>[0]) => {
      costCounters.parseQualifiedPluginActionIdCalls += 1;
      return actual.parseQualifiedPluginActionId(value);
    }) as typeof actual.parseQualifiedPluginActionId,
  };
});

import {
  parseDaemonSessionClientDurableMutation,
  parseRuntimeSessionClientDurableMutation,
} from '@/api/session/client/transport/mutations/sessionClientDurableMutationPersistence';
import {
  createRegisteredSessionStateFieldMutation,
  resolveTranscriptMessageAppendMutationId,
} from '@/api/session/client/transport/mutations/sessionClientDurableMutationTypes';
import { RpcHandlerManager } from './RpcHandlerManager';
import { projectOccurrenceBoundExecutablePluginToolCatalog } from '@/plugins/runtime/toolCatalog';
import {
  decodeIndexedBundledDeclarationManifest,
  renderIndexedBundledDeclaration,
} from '@/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';

describe('W39-D CLI hot-path cost contracts', () => {
  it('#14 hoists createStoredReadSchema calls to lazy singletons across N=50 stored mutation reads', () => {
    const sessionId = 'sess_w39d_stored';
    const turnMutation = (i: number) => ({
      kind: 'session_turn_mutation',
      mutationId: `turn_${i}`,
      createdAt: 1_700_000_000_000 + i,
      attempts: 0,
      nextAttemptAt: 0,
      payload: {
        v: 1,
        sessionId,
        mutationId: `turn_${i}`,
        action: 'begin',
        turnId: `t_${i}`,
        observedAt: 1_700_000_000_000 + i,
      },
    });
    const transcriptMutation = (i: number) => {
      const localId = `loc_${i}`;
      const mutationId = resolveTranscriptMessageAppendMutationId({ sessionId, localId });
      return {
        kind: 'transcript_message_append',
        mutationId,
        createdAt: 1_700_000_000_000 + i,
        attempts: 0,
        nextAttemptAt: 0,
        payload: {
          v: 1,
          source: 'transcript_message_append',
          sessionId,
          mutationId,
          localId,
          createdAt: 1_700_000_000_000 + i,
          updatedAt: 1_700_000_000_000 + i,
          content: `hello ${i}`,
          usageTimingV1: { v: 1, minMs: 1000, maxMs: 2000 },
          provenance: { kind: 'non_dependent', source: 'history' },
        },
      };
    };
    const runnerFieldMutation = (i: number) => {
      const payload = createRegisteredSessionStateFieldMutation({
        sessionId,
        fieldId: 'runtime.sessionRunner',
        deliveryClass: 'durable_best_effort',
        source: 'runtime',
        observedAt: 1_700_000_000_000 + i,
        op: {
          kind: 'set',
          value: {
            v: 1,
            sessionId,
            machineId: 'machine-1',
            daemonId: 'daemon-1',
            observedAtMs: 100 + i,
            runner: {
              pid: 4242,
              runtimeId: 'version:1.2.3',
              cliVersion: '1.2.3',
              entrypointVersion: '1.2.3',
              processCommandHash: 'hash-1',
              entrypointSource: 'process_command',
              startedBy: 'daemon',
              startingMode: 'remote',
            },
            daemon: {
              cliVersion: '1.2.4',
              startedWithCliVersion: '1.2.4',
              currentEntrypointVersion: 'version:1.2.4',
              currentEntrypointSource: 'launch_spec',
            },
            versionState: 'stale',
            statusSource: 'process_command_inferred',
            plannedRestart: { supported: true, eligible: true, disabledReason: null },
          },
        },
      });
      return {
        kind: 'registered_session_state_field',
        mutationId: payload.mutationId,
        createdAt: 1_700_000_000_000 + i,
        attempts: 0,
        nextAttemptAt: 0,
        payload,
      };
    };
    const daemonTurnEnd = (i: number) => ({
      kind: 'session_turn_mutation',
      mutationId: `end_${i}`,
      createdAt: 1_700_000_000_000 + i,
      attempts: 0,
      nextAttemptAt: 0,
      payload: {
        v: 1,
        sessionId,
        mutationId: `end_${i}`,
        action: 'end_session',
        turnId: `t_${i}`,
        observedAt: 1_700_000_000_000 + i,
      },
    });

    costCounters.createStoredReadSchemaCalls = 0;

    for (let i = 0; i < 50; i += 1) {
      const r1 = parseRuntimeSessionClientDurableMutation(turnMutation(i), sessionId, true);
      expect(r1.mutations).toHaveLength(1);
      const r2 = parseRuntimeSessionClientDurableMutation(transcriptMutation(i), sessionId, true);
      expect(r2.mutations).toHaveLength(1);
      const r3 = parseRuntimeSessionClientDurableMutation(runnerFieldMutation(i), sessionId, true);
      expect(r3.mutations).toHaveLength(1);
      const r4 = parseDaemonSessionClientDurableMutation(daemonTurnEnd(i), sessionId, true);
      expect(r4.mutations).toHaveLength(1);
    }

    // 5 distinct stored schemas exercised above -> at most 5 lazy singleton initializations (never O(N)=300+!).
    expect(costCounters.createStoredReadSchemaCalls).toBeLessThanOrEqual(5);

    // Also verify hoisted agent_state_request_settlement validation preserves exact sessionId & mutationId enforcement.
    const validSettlement = parseRuntimeSessionClientDurableMutation({
      kind: 'agent_state_request_settlement',
      mutationId: 'settle_1',
      createdAt: 1_700_000_000_000,
      attempts: 0,
      nextAttemptAt: 0,
      payload: {
        v: 1,
        source: 'agent_state_request_settlement',
        sessionId,
        mutationId: 'settle_1',
        content: { t: 'device_local_v1', c: 'ciphertext' },
      },
    }, sessionId, true);
    expect(validSettlement.mutations).toHaveLength(1);

    const wrongSessionSettlement = parseRuntimeSessionClientDurableMutation({
      kind: 'agent_state_request_settlement',
      mutationId: 'settle_2',
      createdAt: 1_700_000_000_000,
      attempts: 0,
      nextAttemptAt: 0,
      payload: {
        v: 1,
        source: 'agent_state_request_settlement',
        sessionId: 'other_session',
        mutationId: 'settle_2',
        content: { t: 'device_local_v1', c: 'ciphertext' },
      },
    }, sessionId, true);
    expect(wrongSessionSettlement.mutations).toHaveLength(0);
    expect(wrongSessionSettlement.deadLetters[0]?.reason).toBe('invalid_agent_state_request_settlement');
  });

  it('#15 skips SessionGoalControlFailureV1Schema.safeParse on happy-path RPC responses while still parsing real failures', async () => {
    const logger = vi.fn();
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger });
    rpc.registerHandler('ping', async () => ({ ok: true, pong: true }));
    rpc.registerHandler('goalFail', async () => ({
      ok: false,
      error: 'tail drain failed',
      goalControlFailure: { phase: 'tail_drain' },
    }));
    rpc.registerHandler('nonObjectField', async () => ({
      ok: true,
      goalControlFailure: 'not-an-object',
    }));

    costCounters.goalControlFailureSafeParseCalls = 0;

    for (let i = 0; i < 50; i += 1) {
      const response = await rpc.handleRequest({ method: 'machine:ping', params: {} });
      expect(response).toEqual({ ok: true, pong: true });
    }
    await rpc.handleRequest({ method: 'machine:nonObjectField', params: {} });
    expect(costCounters.goalControlFailureSafeParseCalls).toBe(0);

    await rpc.handleRequest({ method: 'machine:goalFail', params: {} });
    expect(costCounters.goalControlFailureSafeParseCalls).toBe(1);
    const completion = logger.mock.calls.at(-1);
    expect(completion?.[1]).toMatchObject({
      goalControlFailure: { phase: 'tail_drain' },
    });
  });

  it('#16a eliminates redundant parseQualifiedPluginActionId re-parse in projectOccurrenceBoundExecutablePluginToolCatalog', () => {
    const pluginId = 'acme.perf.plugin';
    const actions: any[] = [];
    const actionsById = new Map<string, any>();

    for (let i = 0; i < 50; i += 1) {
      const localId = `action-${i}`;
      const identity = { pluginId, localId };
      const resolved = {
        pluginId,
        identity,
        definition: {
          id: localId,
          title: `Action ${i}`,
          description: `Description ${i}`,
          safety: 'safe' as const,
        },
        admittedTarget: {
          declaration: {
            surfaces: ['agent', 'mcp', 'cli'] as const,
            inputSchema: { type: 'object', properties: {} },
            tool: { name: `acme_action_${i}` },
          },
        },
      };
      actions.push(resolved);
      actionsById.set(`${pluginId}/${localId}`, resolved);
    }

    // Add one visible action from a plugin with no active occurrence to verify filtering.
    const orphanPluginId = 'acme.orphan.plugin';
    const orphanResolved = {
      pluginId: orphanPluginId,
      identity: { pluginId: orphanPluginId, localId: 'orphan-op' },
      definition: { id: 'orphan-op', title: 'Orphan', safety: 'safe' as const },
      admittedTarget: {
        declaration: {
          surfaces: ['mcp'] as const,
          inputSchema: { type: 'object', properties: {} },
          tool: { name: 'acme_orphan_op' },
        },
      },
    };
    actions.push(orphanResolved);
    actionsById.set(`${orphanPluginId}/orphan-op`, orphanResolved);

    const runtimeRegistry = {
      contributes: { actions, actionsById },
      targetActionInvocations: {
        evaluateCatalogPolicy: () => ({ outcome: 'visible' as const }),
      },
      readPluginOccurrenceId: (id: string) => (id === pluginId ? 'occ_123' : undefined),
    };

    costCounters.formatQualifiedPluginActionIdCalls = 0;
    costCounters.parseQualifiedPluginActionIdCalls = 0;

    const bound = projectOccurrenceBoundExecutablePluginToolCatalog(runtimeRegistry as any);

    expect(bound).toHaveLength(50);
    expect(bound[0]?.expectedContributorOccurrenceId).toBe('occ_123');
    expect(bound.some(entry => entry.toolId.startsWith(orphanPluginId))).toBe(false);
    expect(costCounters.parseQualifiedPluginActionIdCalls).toBe(0);
    expect(costCounters.formatQualifiedPluginActionIdCalls).toBe(51);

    // Invalid action identity must still fail with the exact protocol validation error.
    const badAction = {
      ...actions[0],
      identity: { pluginId: 'INVALID PLUGIN ID', localId: 'bad' },
    };
    expect(() => projectOccurrenceBoundExecutablePluginToolCatalog({
      contributes: { actions: [badAction], actionsById },
      targetActionInvocations: { evaluateCatalogPolicy: () => ({ outcome: 'visible' as const }) },
      readPluginOccurrenceId: () => undefined,
    } as any)).toThrow();
  });

  it('#16b eliminates duplicate pack() JSON.stringify walks in renderIndexedBundledDeclaration while keeping exact round-trip output', () => {
    const sharedAddress = {
      type: 'object',
      properties: {
        street: { type: 'string', minLength: 1, description: 'Street address line for delivery' },
        city: { type: 'string', minLength: 1, description: 'City name for delivery' },
        postalCode: { type: 'string', minLength: 3, description: 'Postal code for delivery' },
      },
      required: ['street', 'city', 'postalCode'],
      additionalProperties: false,
    };
    const sharedResult = {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        receiptId: { type: 'string', minLength: 1, description: 'Receipt identifier returned by service' },
      },
      required: ['ok', 'receiptId'],
      additionalProperties: false,
    };

    const inputByActionId: Record<string, unknown> = {};
    const resultByActionId: Record<string, unknown> = {};
    const manifestActions: Array<Record<string, unknown>> = [];
    const expectedActions: Array<Record<string, unknown>> = [];

    for (let i = 0; i < 100; i += 1) {
      const id = `op-${i}`;
      const inputSchema = {
        type: 'object',
        properties: {
          requestId: { type: 'string', description: `Request id ${i}` },
          address: i % 2 === 0 ? sharedAddress : structuredClone(sharedAddress),
        },
        required: ['requestId', 'address'],
        additionalProperties: false,
      };
      const resultSchema = i % 2 === 0 ? sharedResult : structuredClone(sharedResult);
      inputByActionId[id] = inputSchema;
      resultByActionId[id] = resultSchema;
      manifestActions.push({ id, inputSchema: null, resultSchema: null });
      expectedActions.push({ id, inputSchema, resultSchema });
    }

    const projection = {
      summary: {
        v: 1 as const,
        declarationDigest: 'a'.repeat(64),
        canonicalDeclarationDigest: 'b'.repeat(64),
        manifest: { v: 2, id: 'acme.declaration.perf', contributes: { actions: manifestActions } },
        inputHintsByActionId: {},
      },
      inputSchema: { valuesByActionId: inputByActionId },
      resultSchema: { valuesByActionId: resultByActionId },
    };
    const expectedManifestJson = JSON.stringify({
      v: 2,
      id: 'acme.declaration.perf',
      contributes: { actions: expectedActions },
    });

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    let publication: string;
    let stringifyCalls = 0;
    try {
      publication = renderIndexedBundledDeclaration(projection);
      stringifyCalls = stringifySpy.mock.calls.length;
    } finally {
      stringifySpy.mockRestore();
    }

    // Baseline does ~1,300+ JSON.stringify calls (collect + pack + ref/name checks).
    // With WeakMap caching and zero pack() re-stringification, calls drop below 550.
    expect(stringifyCalls).toBeLessThan(550);
    expect(createHash('sha256').update(publication).digest('hex')).toBe('9585d251a6b08098e20468567e206cb9dd3c47ca124c838e73deb4056a40bfb0');
    expect(JSON.stringify(decodeIndexedBundledDeclarationManifest(Buffer.from(publication)))).toBe(expectedManifestJson);
  });
});
