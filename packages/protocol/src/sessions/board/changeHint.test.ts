import { describe, expect, it } from 'vitest';
import { readSessionUpdatedMessageChangeHintV1 } from '../../changes/index.js';
import { buildSessionSystemRecordChangeV1, isSessionSystemRecordUnchangedHintV1, readSessionSystemRecordChangeV1 } from './changeHint.js';

describe('Session record change routing', () => {
  it('keeps the physical record entity separate and admits only its strict content-free address', () => {
    const target = { sessionId: 'session-one', address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: 'visual' } } as const;
    const change = buildSessionSystemRecordChangeV1('physical-row', target);
    expect(change.entityId).toBe('session-record:physical-row');
    expect(readSessionSystemRecordChangeV1(change)).toEqual(target);
    for (const hint of [
      { v: 2, sessionRecords: target },
      { ...change.hint, content: 'private content' },
      { v: 1, sessionRecords: { ...target, content: 'private content' } },
    ]) expect(readSessionSystemRecordChangeV1({ ...change, hint })).toBeNull();
    expect(readSessionSystemRecordChangeV1({ ...change, kind: 'session' })).toBeNull();
  });
  it('excludes only known row facts from record invalidation', () => {
    expect(isSessionSystemRecordUnchangedHintV1({ lastMessageSeq: 2, lastMessageId: 'ordinary-message' })).toBe(true);
    // The changes HTTP owner enriches these same stored hints with pending Run targets.
    expect(isSessionSystemRecordUnchangedHintV1({ lastMessageSeq: 2, pendingExecutionRunIds: ['run-one'] })).toBe(true);
    expect(isSessionSystemRecordUnchangedHintV1({ sharedMetadataVersion: 3, pendingExecutionRunIds: [] })).toBe(true);
    for (const hint of [{ metadataVersion: 2 }, { agentStateVersion: 3 }, { metadataVersion: 2, agentStateVersion: 3 },
      { runtimeActivityRevision: 4 }, { latestTurnStatusObservedAt: 100 },
      { latestReadyEventSeq: 7, latestReadyEventAt: 123 }]) {
      expect(isSessionSystemRecordUnchangedHintV1(hint)).toBe(true);
      expect(isSessionSystemRecordUnchangedHintV1({ ...hint, pendingExecutionRunIds: [] })).toBe(true);
      expect(isSessionSystemRecordUnchangedHintV1({ ...hint, followSourceChanged: false })).toBe(true);
      expect(isSessionSystemRecordUnchangedHintV1({ ...hint, followReceiverAvailabilityChanged: false })).toBe(true);
      expect(isSessionSystemRecordUnchangedHintV1({ ...hint, followReceiverAvailabilityChanged: true,
        followReceiverAvailabilityChangedAtCursor: 1 })).toBe(true);
      expect(isSessionSystemRecordUnchangedHintV1({ ...hint, followSourceChanged: false, followSourceUnchangedSinceCursor: 1 })).toBe(true);
      expect(isSessionSystemRecordUnchangedHintV1({ ...hint, workflowOriginUnchangedSinceCursor: 1 })).toBe(true);
      expect(isSessionSystemRecordUnchangedHintV1({ ...hint, workflowOriginUnchangedSinceCursor: 1.5 })).toBe(false);
      expect(isSessionSystemRecordUnchangedHintV1({ ...hint, followSourceChanged: true })).toBe(false);
      expect(isSessionSystemRecordUnchangedHintV1({ ...hint, futureAccessFact: true })).toBe(false);
    }
    for (const hint of [null, {}, { lastMessageSeq: 2, futureAccessFact: true }, { access: 'revoked' }]) {
      expect(isSessionSystemRecordUnchangedHintV1(hint)).toBe(false);
    }
    for (const hint of [{ pendingExecutionRunIds: [] }, { lastMessageSeq: 2, pendingExecutionRunIds: [7] },
      { lastMessageSeq: 2, pendingExecutionRunIds: [], futureAccessFact: true }]) {
      expect(isSessionSystemRecordUnchangedHintV1(hint)).toBe(false);
    }
  });
  it('carries a durable row revision as a known row fact and reads it only when well-formed', () => {
    const hint = { updatedMessageSeq: 15, updatedMessageId: 'm15', updatedMessageUpdatedAt: 1_700_000_000_123 };
    expect(isSessionSystemRecordUnchangedHintV1(hint)).toBe(true);
    expect(isSessionSystemRecordUnchangedHintV1({ ...hint, pendingExecutionRunIds: [] })).toBe(true);
    expect(readSessionUpdatedMessageChangeHintV1({ kind: 'session', hint }))
      .toEqual({ seq: 15, messageId: 'm15', updatedAt: 1_700_000_000_123 });
    // Hints without (or with a malformed) revision keep the conservative read.
    for (const updatedMessageUpdatedAt of [undefined, -1, 1.5, '1700000000123']) {
      expect(readSessionUpdatedMessageChangeHintV1({ kind: 'session', hint: { ...hint, updatedMessageUpdatedAt } }))
        .toEqual({ seq: 15, messageId: 'm15' });
    }
  });
  it('matches strict row-only hint semantics across all arms and edge cases without invoking Zod parsing on the hot path', () => {
    const validCases: unknown[] = [
      { lastMessageSeq: 0 },
      { lastMessageSeq: 12, lastMessageId: 'msg-1' },
      { lastMessageSeq: 12, memoryIndexableAppendChanged: true },
      { lastMessageSeq: 12, memoryIndexableAppendChanged: false, memoryIndexableAppendUnchangedSinceCursor: 4 },
      { lastMessageSeq: 12, lastMessageId: undefined },
      { updatedMessageSeq: 0 },
      { updatedMessageSeq: 4, updatedMessageId: 'm4', updatedMessageUpdatedAt: 1_700_000_000_000 },
      { sharedMetadataVersion: 0 },
      { lastViewedSessionSeq: 9 },
      { metadataVersion: 1 },
      { metadataVersion: 1, agentStateVersion: 2 },
      { metadataVersion: 1, agentStateVersion: undefined },
      { agentStateVersion: 2 },
      { runtimeActivityRevision: 5 },
      { latestTurnStatusObservedAt: 0 },
      { latestReadyEventSeq: 0, latestReadyEventAt: 0 },
      { pendingVersion: 1, pendingCount: 0 },
      {
        pendingVersion: 2, pendingCount: 1, pendingBlockedCount: 0, meaningfulActivityAt: 1_700_000_000_000,
        pendingActivationRequestId: 'req-1',
        pendingActivationHint: { requestId: 'req-1', pendingVersion: 2, afterCursor: 3 },
        transcriptSeq: 5,
      },
      {
        lastMessageSeq: 3,
        pendingActivationHint: { requestId: 'req-1', pendingVersion: 0, afterCursor: 1 },
        pendingExecutionRunIds: ['run-1', '  run-2  '],
        teamSharedResourcesAffect: false,
        teamSharedResourcesUnchangedSinceCursor: 0,
        followSourceChanged: false,
        followSourceUnchangedSinceCursor: 4,
        workflowOriginUnchangedSinceCursor: 5,
        usageAccountingChanged: false,
        usageAccountingUnchangedSinceCursor: 6,
        memoryInputsChanged: false,
        memoryInputsUnchangedSinceCursor: 7,
        memoryLocalityChanged: false,
        memoryLocalityUnchangedSinceCursor: 8,
        transcriptSeq: 3,
        followReceiverAvailabilityChanged: true,
        followReceiverAvailabilityChangedAtCursor: 9,
        transcriptRevisedAtCursor: 10,
      },
      Object.assign(Object.create(null), { lastMessageSeq: 1, memoryLocalityChanged: false }),
    ];
    for (const valid of validCases) {
      expect(isSessionSystemRecordUnchangedHintV1(valid), JSON.stringify(valid)).toBe(true);
    }

    const invalidCases: unknown[] = [
      undefined,
      null,
      'string',
      42,
      true,
      [],
      new Date(),
      {},
      { lastMessageSeq: -1 },
      { lastMessageSeq: 1.5 },
      { lastMessageSeq: Number.NaN },
      { lastMessageSeq: Number.POSITIVE_INFINITY },
      { lastMessageSeq: Number.MAX_SAFE_INTEGER + 1 },
      { lastMessageSeq: '1' },
      { lastMessageSeq: undefined },
      { lastMessageSeq: 1, lastMessageId: 123 },
      { lastMessageSeq: 1, updatedMessageSeq: 1 },
      { lastMessageSeq: 1, updatedMessageId: undefined },
      { metadataVersion: 1, lastMessageSeq: 2 },
      { agentStateVersion: 1, metadataVersion: undefined },
      { latestReadyEventSeq: 1 },
      { latestReadyEventAt: 1 },
      { latestReadyEventSeq: 1, latestReadyEventAt: -1 },
      { lastMessageSeq: 1, extraKey: undefined },
      { lastMessageSeq: 1, teamSharedResourcesAffect: true },
      { lastMessageSeq: 1, usageAccountingChanged: true },
      { lastMessageSeq: 1, memoryInputsChanged: true },
      { lastMessageSeq: 1, memoryLocalityChanged: true },
      { lastMessageSeq: 1, memoryIndexableAppendChanged: 'false' },
      { lastMessageSeq: 1, memoryIndexableAppendUnchangedSinceCursor: -1 },
      { lastMessageSeq: 1, followReceiverAvailabilityChanged: 'yes' },
      { lastMessageSeq: 1, pendingExecutionRunIds: ['   '] },
      { lastMessageSeq: 1, pendingExecutionRunIds: ['x'.repeat(192)] },
      { lastMessageSeq: 1, pendingExecutionRunIds: 'run-1' },
      { lastMessageSeq: 1, pendingActivationHint: { requestId: '', pendingVersion: 0, afterCursor: 1 } },
      { lastMessageSeq: 1, pendingActivationHint: { requestId: 'r', pendingVersion: -1, afterCursor: 1 } },
      { lastMessageSeq: 1, pendingActivationHint: { requestId: 'r', pendingVersion: 0, afterCursor: 0 } },
      { lastMessageSeq: 1, pendingActivationHint: { requestId: 'r', pendingVersion: 0, afterCursor: 1, extra: true } },
      { lastMessageSeq: 1, pendingActivationHint: { requestId: 'r', pendingVersion: 0, afterCursor: 1, extra: undefined } },
      { lastMessageSeq: 1, pendingActivationHint: [] },
      { pendingVersion: 1 },
      { pendingCount: 0 },
      { pendingVersion: 1, pendingCount: -1 },
      { pendingVersion: 1, pendingCount: 0, pendingBlockedCount: -1 },
      { pendingVersion: 1, pendingCount: 0, meaningfulActivityAt: '100' },
      { pendingVersion: 1, pendingCount: 0, pendingActivationRequestId: 1 },
      { pendingVersion: 1, pendingCount: 0, sessionRecords: {} },
      { pendingVersion: 1, pendingCount: 0, lastMessageSeq: 1 },
      { lastMessageSeq: 1, meaningfulActivityAt: 100 },
    ];
    for (const invalid of invalidCases) {
      expect(isSessionSystemRecordUnchangedHintV1(invalid), String(invalid)).toBe(false);
    }

    // Cost contract: hot-path check must execute in pure JS without allocating/invoking Zod parsers.
    const probe = { lastMessageSeq: 99, lastMessageId: 'm99', memoryLocalityChanged: false, transcriptSeq: 99 };
    const start = performance.now();
    let accepted = 0;
    for (let i = 0; i < 20_000; i += 1) {
      if (isSessionSystemRecordUnchangedHintV1(probe)) accepted += 1;
    }
    const elapsedMs = performance.now() - start;
    expect(accepted).toBe(20_000);
    // Pure JS check takes ~1-5ms for 20k iterations; Zod union safeParse takes ~80-400ms.
    console.info('CHANGE_HINT_20K_MS', elapsedMs.toFixed(2));
    expect(elapsedMs).toBeLessThan(35);
  });
});
