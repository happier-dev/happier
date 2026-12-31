import type {
  ActionsService,
  PluginActionResultById,
} from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';

import type { ConversationOutwardDeliveryResult } from './outwardDelivery.js';
import {
  dismissConversationSessionProjectionNotice,
  createConversationSessionProjectionCollectionStore,
  createConversationSessionProjectionFrontierRow,
  readConversationSessionProjectionNoHistoryBaseline,
  projectConversationSessionTranscriptPage,
  type ConversationSessionProjectionFrontier,
  type ConversationSessionProjectionStore,
} from './sessionProjection.js';

type ProjectionBinding = Readonly<{
  bindingId: string;
  revision: number;
  connectionId: string;
  target: Readonly<{
    sessionId: string;
    deliveryMode: 'repliesOnly' | 'mirrorSession';
  }>;
}>;

function binding(deliveryMode: 'repliesOnly' | 'mirrorSession' = 'mirrorSession'): ProjectionBinding {
  return {
    bindingId: 'binding-1',
    revision: 7,
    connectionId: 'connection-1',
    target: { sessionId: 'session-1', deliveryMode },
  };
}

function frontier(): ConversationSessionProjectionFrontier {
  return {
    targetSessionId: 'session-1',
    transcriptCursor: '3',
    lastScannedSeq: 3,
    revision: 4,
  };
}

class MemoryProjectionStore implements ConversationSessionProjectionStore {
  readonly updates: Array<Readonly<{
    expectedBindingRevision: number;
    frontierRowId: string;
    expectedFrontierRowRevision: number;
    frontier: ConversationSessionProjectionFrontier;
  }>> = [];

  constructor(
    private readonly currentBinding: ProjectionBinding,
    private currentFrontier: ConversationSessionProjectionFrontier,
  ) {}

  async read() {
    return {
      kind: 'ready' as const,
      binding: this.currentBinding,
      frontier: this.currentFrontier,
      frontierRowId: 'frontier-1',
      frontierRowRevision: 4,
    };
  }

  async compareAndSwap(input: Readonly<{
    bindingId: string;
    expectedBindingRevision: number;
    frontierRowId: string;
    expectedFrontierRowRevision: number;
    frontier: ConversationSessionProjectionFrontier;
  }>) {
    if (input.bindingId !== this.currentBinding.bindingId
      || input.expectedBindingRevision !== this.currentBinding.revision
      || input.frontierRowId !== 'frontier-1'
      || input.expectedFrontierRowRevision !== 4) {
      return { kind: 'conflict' as const };
    }
    this.updates.push(input);
    this.currentFrontier = input.frontier;
    return { kind: 'updated' as const };
  }

  async recordHistoryGap() {
    return { kind: 'recorded' as const };
  }
}

class MemoryProjectionCollection {
  readonly rows = new Map<string, Readonly<{
    rowId: string;
    revision: number;
    value: Record<string, unknown>;
  }>>();

  async get(rowId: string) {
    return this.rows.get(rowId) ?? null;
  }

  async batch(operations: readonly Readonly<Record<string, unknown>>[]) {
    for (const operation of operations) {
      if (operation.kind !== 'assert') continue;
      const rowId = operation.rowId;
      const expectedRevision = operation.expectedRevision;
      const current = typeof rowId === 'string' ? this.rows.get(rowId) : undefined;
      if (typeof expectedRevision !== 'number' || current?.revision !== expectedRevision) {
        return {
          status: 'conflict' as const,
          conflicts: [{
            rowId: typeof rowId === 'string' ? rowId : '',
            revision: current?.revision ?? 0,
            deleted: false as const,
          }],
        };
      }
    }
    const results: Array<Readonly<{ rowId: string; revision: number; deleted: false }>> = [];
    for (const operation of operations) {
      if (operation.kind !== 'put' || operation.value === null || typeof operation.value !== 'object') continue;
      const value = operation.value as Record<string, unknown>;
      const rowId = value.id;
      const expectedRevision = operation.expectedRevision;
      const current = typeof rowId === 'string' ? this.rows.get(rowId) : undefined;
      if (typeof rowId !== 'string'
        || (expectedRevision === 'absent' ? current !== undefined : current?.revision !== expectedRevision)) {
        return {
          status: 'conflict' as const,
          conflicts: [{
            rowId: typeof rowId === 'string' ? rowId : '',
            revision: current?.revision ?? 0,
            deleted: false as const,
          }],
        };
      }
      const row = { rowId, revision: (current?.revision ?? 0) + 1, value };
      this.rows.set(rowId, row);
      results.push({ rowId, revision: row.revision, deleted: false });
    }
    return { status: 'updated' as const, results, changeCursor: 1 };
  }
}

function persistedProjectionBindingRow(input: Readonly<{
  revision?: number;
  deliveryMode?: 'repliesOnly' | 'mirrorSession';
}> = {}) {
  const revision = input.revision ?? 7;
  return {
    rowId: 'binding-1',
    revision,
    value: {
      id: 'binding-1',
      'record-kind': 'binding',
      v: 1,
      'connection-id': 'connection-1',
      'binding-id': 'binding-1',
      'created-at': 100,
      'updated-at': 100,
      payload: {
        endpoint: { kind: 'direct', audience: 'direct', id: 'chat-1' },
        target: {
          kind: 'session',
          sessionId: 'session-1',
          policy: {
            deliveryMode: input.deliveryMode ?? 'mirrorSession',
            permissionCeiling: 'read-only',
            approvals: { kind: 'off' },
            newSession: { kind: 'off' },
          },
        },
        allowedPrincipalIds: ['person-1'],
        allowBotSenders: false,
        inputMode: 'allAllowedMessages',
        inboundDebounceMs: 750,
        linkPreviewPolicy: 'suppress',
        senderFeedback: 'off',
        authorityEpoch: 1,
        enabled: true,
        deletionState: 'none',
      },
    },
  };
}

function actions(result: PluginActionResultById['session.transcript.get']) {
  const execute = vi.fn(async () => result);
  // Fixture boundary: the projection only invokes the public Actions service.
  return { execute } as unknown as ActionsService & Readonly<{ execute: typeof execute }>;
}

function rejectingActions(error: unknown) {
  const execute = vi.fn(async () => {
    throw error;
  });
  // Fixture boundary: the projection only invokes the public Actions service.
  return { execute } as unknown as ActionsService & Readonly<{ execute: typeof execute }>;
}

function delivered(): ConversationOutwardDeliveryResult {
  return {
    kind: 'settled',
    custody: { state: 'delivered', attemptCount: 1, providerMessageIds: ['message-1'] },
  };
}

describe('Conversation Session mirror projection', () => {
  it('suppresses its own user input but delivers its final answer and collaborator items before advancing', async () => {
    const store = new MemoryProjectionStore(binding(), frontier());
    const actionService = actions({
      ok: true,
      projection: 'externalShareableV1',
      sessionId: 'session-1',
      scannedThroughSeq: 7,
      nextCursor: '7',
      hasMore: false,
      items: [
        {
          kind: 'userText',
          sessionId: 'session-1',
          seq: 4,
          itemId: 'semantic-4',
          localId: 'local-4',
          text: 'echo this channel input nowhere',
          origin: {
            v: 1,
            producer: 'pluginSession',
            actor: 'collaborator',
            sourceAuthority: {
              mediatorPluginId: 'happier.channels',
              sourceRef: 'channels:binding:binding-1',
              sourceRevisionOrEpoch: '4:7',
            },
          },
        },
        {
          kind: 'userText',
          sessionId: 'session-1',
          seq: 5,
          itemId: 'semantic-5',
          localId: 'local-5',
          text: 'a collaborator wrote this',
          origin: { v: 1, producer: 'pluginSession', actor: 'collaborator' },
        },
        {
          kind: 'assistantText',
          sessionId: 'session-1',
          seq: 6,
          itemId: 'semantic-6',
          turnId: 'turn-6',
          final: 'completed',
          text: 'deliver the final answer to its source binding',
          consumedInputs: [{
            localId: 'local-4',
            origin: {
              v: 1,
              producer: 'pluginSession',
              actor: 'collaborator',
              sourceAuthority: {
                mediatorPluginId: 'happier.channels',
                sourceRef: 'channels:binding:binding-1',
                sourceRevisionOrEpoch: '4:7',
              },
            },
          }],
        },
        {
          kind: 'assistantText',
          sessionId: 'session-1',
          seq: 7,
          itemId: 'semantic-7',
          turnId: 'turn-7',
          final: 'completed',
          text: 'mirror this final collaborator reply',
          consumedInputs: [{
            localId: 'local-5',
            origin: { v: 1, producer: 'pluginSession', actor: 'collaborator' },
          }],
        },
      ],
    });
    const deliveredItems: string[] = [];
    const signal = new AbortController().signal;

    const result = await projectConversationSessionTranscriptPage({
      actions: actionService,
      store,
      bindingId: 'binding-1',
      signal,
      deliver: async ({ item, source }) => {
        deliveredItems.push(item.itemId);
        expect(source).toEqual({
          kind: 'sessionProjection',
          sessionId: 'session-1',
          semanticItemId: item.itemId,
        });
        return delivered();
      },
    });

    expect(actionService.execute).toHaveBeenCalledWith(
      'session.transcript.get',
      {
        sessionId: 'session-1',
        projection: 'externalShareableV1',
        cursor: '3',
        limit: 100,
      },
      { signal },
    );
    expect(deliveredItems).toEqual(['semantic-5', 'semantic-6', 'semantic-7']);
    expect(store.updates).toEqual([{
      bindingId: 'binding-1',
      expectedBindingRevision: 7,
      frontierRowId: 'frontier-1',
      expectedFrontierRowRevision: 4,
      frontier: {
        targetSessionId: 'session-1',
        transcriptCursor: '7',
        lastScannedSeq: 7,
        revision: 5,
      },
    }]);
    expect(result).toEqual({ kind: 'advanced', hasMore: false, deliveredItemCount: 3 });
  });


  it('delivers automatic Session text and annotates only person-authored text', async () => {
    const store = new MemoryProjectionStore(binding(), frontier());
    const actionService = actions({
      ok: true,
      projection: 'externalShareableV1',
      sessionId: 'session-1',
      scannedThroughSeq: 5,
      nextCursor: '5',
      hasMore: false,
      items: [
        {
          kind: 'userText', sessionId: 'session-1', seq: 4, itemId: 'session-action', localId: 'session-action-local',
          text: 'Automation wrote into the Session',
          origin: { v: 1, producer: 'sessionAction', actor: 'owner' },
        },
        {
          kind: 'userText', sessionId: 'session-1', seq: 5, itemId: 'happier-app', localId: 'happier-app-local',
          text: 'A person typed this',
          origin: { v: 1, producer: 'happierApp', actor: 'owner' },
        },
      ],
    });
    const sources: unknown[] = [];

    await expect(projectConversationSessionTranscriptPage({
      actions: actionService,
      store,
      bindingId: 'binding-1',
      signal: new AbortController().signal,
      deliver: async ({ source }) => {
        sources.push(source);
        return delivered();
      },
    })).resolves.toEqual({ kind: 'advanced', hasMore: false, deliveredItemCount: 2 });

    expect(sources).toEqual([
      { kind: 'sessionProjection', sessionId: 'session-1', semanticItemId: 'session-action' },
      { kind: 'sessionProjection', sessionId: 'session-1', semanticItemId: 'happier-app', author: 'person' },
    ]);
  });

  it('does not advance across a delivery that is not durably terminal', async () => {
    const store = new MemoryProjectionStore(binding(), frontier());
    const actionService = actions({
      ok: true,
      projection: 'externalShareableV1',
      sessionId: 'session-1',
      scannedThroughSeq: 5,
      nextCursor: '5',
      hasMore: false,
      items: [
        {
          kind: 'userText',
          sessionId: 'session-1',
          seq: 4,
          itemId: 'semantic-4',
          localId: 'local-4',
          text: 'first',
          origin: { v: 1, producer: 'pluginSession', actor: 'collaborator' },
        },
        {
          kind: 'userText',
          sessionId: 'session-1',
          seq: 5,
          itemId: 'semantic-5',
          localId: 'local-5',
          text: 'must wait',
          origin: { v: 1, producer: 'pluginSession', actor: 'collaborator' },
        },
      ],
    });
    const deliver = vi.fn(async () => (
      { kind: 'notAttempted', reason: 'notDue' } as const
    ));

    await expect(projectConversationSessionTranscriptPage({
      actions: actionService,
      store,
      bindingId: 'binding-1',
      signal: new AbortController().signal,
      deliver,
    })).resolves.toEqual({ kind: 'blocked', reason: 'deliveryPending', semanticItemId: 'semantic-4' });

    expect(deliver).toHaveBeenCalledTimes(1);
    expect(store.updates).toEqual([]);
  });

  it('advances the frontier when deterministic delivery custody was already retired', async () => {
    const store = new MemoryProjectionStore(binding(), frontier());
    const actionService = actions({
      ok: true,
      projection: 'externalShareableV1',
      sessionId: 'session-1',
      scannedThroughSeq: 4,
      nextCursor: '4',
      hasMore: false,
      items: [{
        kind: 'userText',
        sessionId: 'session-1',
        seq: 4,
        itemId: 'semantic-retired',
        localId: 'local-retired',
        text: 'already delivered inside the recovery window',
        origin: { v: 1, producer: 'pluginSession', actor: 'collaborator' },
      }],
    });

    await expect(projectConversationSessionTranscriptPage({
      actions: actionService,
      store,
      bindingId: 'binding-1',
      signal: new AbortController().signal,
      deliver: async () => ({ kind: 'retired' }),
    })).resolves.toEqual({ kind: 'advanced', hasMore: false, deliveredItemCount: 1 });
    expect(store.updates).toHaveLength(1);
  });

  it('reports an invalid canonical cursor as a history gap without inventing a replacement cursor', async () => {
    const store = new MemoryProjectionStore(binding(), frontier());
    const actionService = rejectingActions(new PluginError({
      code: 'invalid_cursor',
      message: 'invalid_cursor',
    }));

    await expect(projectConversationSessionTranscriptPage({
      actions: actionService,
      store,
      bindingId: 'binding-1',
      signal: new AbortController().signal,
      deliver: async () => delivered(),
    })).resolves.toEqual({ kind: 'historyGap', reason: 'cursorRejected', disposition: 'recorded' });

    expect(store.updates).toEqual([]);
  });

  it('prioritizes caller cancellation over a raced transcript cursor rejection', async () => {
    const store = new MemoryProjectionStore(binding(), frontier());
    const controller = new AbortController();
    const execute = vi.fn(async () => {
      controller.abort();
      throw new PluginError({ code: 'invalid_cursor', message: 'invalid_cursor' });
    });

    await expect(projectConversationSessionTranscriptPage({
      actions: { execute } as unknown as ActionsService,
      store,
      bindingId: 'binding-1',
      signal: controller.signal,
      deliver: async () => delivered(),
    })).resolves.toEqual({ kind: 'unavailable', reason: 'cancelled' });

    expect(store.updates).toEqual([]);
  });
});

describe('Conversation Session projection no-history baseline', () => {
  it('projects a content-free receipt for accepted binding input even in repliesOnly mode', async () => {
    const onAcceptedInput = vi.fn();
    await projectConversationSessionTranscriptPage({
      actions: actions({ ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        scannedThroughSeq: 4, nextCursor: '4', hasMore: false, items: [{
          kind: 'userText', sessionId: 'session-1', seq: 4, itemId: 'accepted', localId: 'input-1',
          text: 'PRIVATE PATH AND TOOL ARGUMENTS',
          origin: { v: 1, producer: 'pluginSession', actor: 'collaborator',
            sourceAuthority: { mediatorPluginId: 'happier.channels', sourceRef: 'channels:binding:binding-1', sourceRevisionOrEpoch: '1:1' } },
        }] }),
      store: new MemoryProjectionStore(binding('repliesOnly'), frontier()),
      bindingId: 'binding-1', signal: new AbortController().signal,
      onAcceptedInput, deliver: async () => delivered(),
    });
    expect(onAcceptedInput.mock.calls).toEqual([[{ localId: 'input-1' }]]);
  });
  it('acquires the host-owned no-history cursor in one read without replaying existing items', async () => {
    const signal = new AbortController().signal;
    const execute = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        projection: 'externalShareableV1',
        sessionId: 'session-new',
        scannedThroughSeq: 104,
        nextCursor: '104',
        hasMore: false,
        items: [],
      });

    await expect(readConversationSessionProjectionNoHistoryBaseline({
      actions: { execute } as unknown as ActionsService,
      sessionId: 'session-new',
      signal,
    })).resolves.toEqual({
      kind: 'ready',
      transcriptCursor: '104',
      lastScannedSeq: 104,
    });

    expect(execute).toHaveBeenNthCalledWith(
      1,
      'session.transcript.get',
      { sessionId: 'session-new', projection: 'externalShareableV1', cursor: 'tail', limit: 100 },
      { signal },
    );
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('refuses to retarget from a non-advancing page rather than inventing a cursor', async () => {
    const execute = vi.fn(async () => ({
      ok: true,
      projection: 'externalShareableV1',
      sessionId: 'session-new',
      scannedThroughSeq: 100,
      hasMore: true,
      items: [],
    }));

    await expect(readConversationSessionProjectionNoHistoryBaseline({
      actions: { execute } as unknown as ActionsService,
      sessionId: 'session-new',
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'retry', reason: 'publicationBarrier' });
  });

  it.each([-1, Number.MAX_SAFE_INTEGER + 1])('rejects an unsafe host projection frontier: %s', async seq => {
    const execute = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        projection: 'externalShareableV1',
        sessionId: 'session-new',
        scannedThroughSeq: seq,
        nextCursor: '90',
        hasMore: false,
        items: [],
      });

    await expect(readConversationSessionProjectionNoHistoryBaseline({
      actions: { execute } as unknown as ActionsService,
      sessionId: 'session-new',
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'historyGap', reason: 'projectionMismatch' });

    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('preserves the host Action failure code for a failed baseline without disclosing its message', async () => {
    const result = await readConversationSessionProjectionNoHistoryBaseline({
      actions: { execute: async () => { throw new PluginError({
        code: 'unsupported_action', message: 'PRIVATE_TRANSCRIPT_DIAGNOSTIC', retryable: false,
      }); } } as unknown as ActionsService,
      sessionId: 'session-new', signal: new AbortController().signal,
    });
    expect(result).toEqual({ kind: 'unavailable', reason: 'transcriptUnavailable', actionErrorCode: 'unsupported_action' });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_TRANSCRIPT_DIAGNOSTIC');
  });

  it('accepts an empty initial terminal page as the no-history baseline', async () => {
    const execute = vi.fn(async () => ({
      ok: true,
      projection: 'externalShareableV1',
      sessionId: 'session-new',
      scannedThroughSeq: 0,
      hasMore: false,
      items: [],
    }));

    await expect(readConversationSessionProjectionNoHistoryBaseline({
      actions: { execute } as unknown as ActionsService,
      sessionId: 'session-new',
      signal: new AbortController().signal,
    })).resolves.toEqual({
      kind: 'ready',
      transcriptCursor: null,
      lastScannedSeq: 0,
    });
  });
});

describe('Conversation Session projection retained frontier', () => {
  it.each(['retained', 'rejected'] as const)('automatically rejoins the current tail, retains the notice and delivers only future transcript items: %s', async source => {
    const collection = new MemoryProjectionCollection();
    collection.rows.set('binding-1', persistedProjectionBindingRow());
    const notice = { kind: 'historyGap', reason: 'cursorRejected', reportedAt: 100 };
    const row = createConversationSessionProjectionFrontierRow({
      bindingId: 'binding-1', targetSessionId: 'session-1',
      transcriptCursor: source === 'retained' ? notice : 'old-cursor', lastScannedSeq: 8, revision: 5, now: 100,
    });
    collection.rows.set(row.id, { rowId: row.id, revision: 3, value: row });
    const signal = new AbortController().signal;
    const store = createConversationSessionProjectionCollectionStore({ stateCollection: collection as never, signal });
    const requestedCursors: unknown[] = [];
    const execute = vi.fn(async (_action: unknown, request: { cursor?: string | null; limit: number }) => {
      requestedCursors.push(request.cursor);
      if (request.cursor === 'old-cursor') throw new PluginError({ code: 'invalid_cursor', message: 'Cursor expired.' });
      return request.cursor === 'tail' ? {
        ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        scannedThroughSeq: 12, nextCursor: '12', hasMore: false,
        items: [],
      } : {
        ok: true, projection: 'externalShareableV1', sessionId: 'session-1',
        scannedThroughSeq: 13, nextCursor: '13', hasMore: false,
        items: [{ kind: 'userText', sessionId: 'session-1', seq: 13,
          itemId: 'future-item', localId: 'future-local', text: 'future only',
          origin: { v: 1, producer: 'pluginSession', actor: 'collaborator' } }],
      };
    });
    const deliveredItems: string[] = [];
    const project = () => projectConversationSessionTranscriptPage({
      actions: { execute } as unknown as ActionsService, store, bindingId: 'binding-1', signal, now: () => 100,
      deliver: async ({ item }) => { deliveredItems.push(item.itemId); return delivered(); },
    });
    await expect(project()).resolves.toEqual({ kind: 'advanced', hasMore: false, deliveredItemCount: 0 });
    expect(deliveredItems).toEqual([]);
    await expect(project()).resolves.toEqual({ kind: 'advanced', hasMore: false, deliveredItemCount: 1 });
    expect(deliveredItems).toEqual(['future-item']);
    expect(requestedCursors).toEqual(source === 'retained' ? ['tail', '12'] : ['old-cursor', 'tail', '12']);
    expect(collection.rows.get(row.id)?.value).toMatchObject({
      payload: { transcriptCursor: { ...notice, cursor: '13' }, lastScannedSeq: 13 },
    });
    const recoveredFrontier = collection.rows.get(row.id);
    if (recoveredFrontier === undefined) throw new Error('Expected recovered frontier');
    await dismissConversationSessionProjectionNotice({
      stateCollection: collection as never, bindingId: 'binding-1', expectedBindingRevision: 7,
      expectedFrontierRevision: recoveredFrontier.revision, signal, now: 200,
    });
    expect(collection.rows.get(row.id)?.value).toMatchObject({
      payload: { transcriptCursor: '13', lastScannedSeq: 13 },
    });
    expect(requestedCursors).toEqual(source === 'retained' ? ['tail', '12'] : ['old-cursor', 'tail', '12']);
  });

  it('dismisses a recovered notice without reading or moving the current transcript cursor', async () => {
    const collection = new MemoryProjectionCollection();
    collection.rows.set('binding-1', persistedProjectionBindingRow());
    const frontierRow = createConversationSessionProjectionFrontierRow({
      bindingId: 'binding-1',
      targetSessionId: 'session-1',
      transcriptCursor: { kind: 'historyGap', reason: 'cursorRejected', reportedAt: 100, cursor: '12', retiredCursor: 'old' },
      lastScannedSeq: 12,
      revision: 5,
      now: 100,
    });
    collection.rows.set(frontierRow.id, {
      rowId: frontierRow.id,
      revision: 3,
      value: frontierRow,
    });
    await expect(dismissConversationSessionProjectionNotice({
      stateCollection: collection as never,
      bindingId: 'binding-1',
      expectedBindingRevision: 7,
      expectedFrontierRevision: 3,
      signal: new AbortController().signal,
      now: 200,
    })).resolves.toEqual({ bindingRevision: 7, frontierRevision: 4 });
    expect(collection.rows.get(frontierRow.id)?.value).toMatchObject({
      payload: { transcriptCursor: '12', lastScannedSeq: 12, revision: 6 },
    });
  });

  it('reads the canonical binding/frontier pair and advances only with its binding-revision guard', async () => {
    const collection = new MemoryProjectionCollection();
    collection.rows.set('binding-1', persistedProjectionBindingRow());
    const initialFrontier = createConversationSessionProjectionFrontierRow({
      bindingId: 'binding-1',
      targetSessionId: 'session-1',
      transcriptCursor: '3',
      lastScannedSeq: 3,
      revision: 4,
      now: 100,
    });
    collection.rows.set(initialFrontier.id, {
      rowId: initialFrontier.id,
      revision: 4,
      value: initialFrontier,
    });
    const store = createConversationSessionProjectionCollectionStore({
      stateCollection: collection as never,
      signal: new AbortController().signal,
    });

    const current = await store.read({
      bindingId: 'binding-1',
      signal: new AbortController().signal,
    });

    expect(current).toMatchObject({
      kind: 'ready',
      binding: {
        bindingId: 'binding-1',
        revision: 7,
        connectionId: 'connection-1',
        target: { sessionId: 'session-1', deliveryMode: 'mirrorSession' },
      },
      frontier: {
        targetSessionId: 'session-1',
        transcriptCursor: '3',
        lastScannedSeq: 3,
        revision: 4,
      },
      frontierRowId: initialFrontier.id,
      frontierRowRevision: 4,
    });
    if (current.kind !== 'ready') throw new Error('expected retained projection state');

    await expect(store.compareAndSwap({
      bindingId: 'binding-1',
      expectedBindingRevision: 7,
      frontierRowId: current.frontierRowId,
      expectedFrontierRowRevision: 4,
      frontier: {
        targetSessionId: 'session-1',
        transcriptCursor: '4',
        lastScannedSeq: 4,
        revision: 5,
      },
    })).resolves.toEqual({ kind: 'updated' });

    await expect(store.compareAndSwap({
      bindingId: 'binding-1',
      expectedBindingRevision: 6,
      frontierRowId: current.frontierRowId,
      expectedFrontierRowRevision: 5,
      frontier: {
        targetSessionId: 'session-1',
        transcriptCursor: '5',
        lastScannedSeq: 5,
        revision: 6,
      },
    })).resolves.toEqual({ kind: 'conflict' });
  });

  it('fails closed when the canonical binding or frontier row is malformed', async () => {
    const collection = new MemoryProjectionCollection();
    const canonicalBinding = persistedProjectionBindingRow({
      revision: 1,
      deliveryMode: 'repliesOnly',
    });
    collection.rows.set('binding-1', {
      ...canonicalBinding,
      value: {
        ...canonicalBinding.value,
        payload: {
          ...canonicalBinding.value.payload,
          senderFeedback: 'not-a-policy',
        },
      },
    });
    const store = createConversationSessionProjectionCollectionStore({
      stateCollection: collection as never,
      signal: new AbortController().signal,
    });

    await expect(store.read({
      bindingId: 'binding-1',
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'bindingUnavailable' });

    const validBinding = collection.rows.get('binding-1');
    if (validBinding === undefined) throw new Error('expected binding fixture');
    collection.rows.set('binding-1', {
      ...validBinding,
      value: {
        ...validBinding.value,
        payload: {
          ...(validBinding.value.payload as Readonly<Record<string, unknown>>),
          senderFeedback: 'off',
        },
      },
    });
    const frontier = createConversationSessionProjectionFrontierRow({
      bindingId: 'binding-1',
      targetSessionId: 'session-1',
      transcriptCursor: null,
      lastScannedSeq: 0,
      revision: 1,
      now: 100,
    });
    collection.rows.set(frontier.id, {
      rowId: frontier.id,
      revision: 1,
      value: { ...frontier, 'created-at': 'not-a-timestamp' },
    });

    await expect(store.read({
      bindingId: 'binding-1',
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'frontierUnavailable' });
  });
});
