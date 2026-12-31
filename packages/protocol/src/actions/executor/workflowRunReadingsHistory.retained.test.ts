import { expect, it } from 'vitest';

import { randomBytes } from 'node:crypto';
import { createWorkflowAccountRunActionOwner, type WorkflowAccountRunActionDeps } from './workflowRunActions.js';
import { WorkflowRunReadingsResultV1Schema } from '../../workflows/workflowRunReadingsV1.js';
import { WorkflowRunRecipientCensusResponseV1Schema } from '../../workflows/workflowRunKeyV1.js';
import { WorkflowRunInvocationIndexV1Schema, WorkflowProgressEnvelopeV1Schema } from '../../workflows/workflowProgressV1.js';
import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '../../workflows/workflowStoredContentV1.js';
import { sealOwnResourceDataKeyEnvelopeV1 } from '../../crypto/encryptedDataKeyEnvelopeV1.js';
import { encodeBase64 } from '../../crypto/base64.js';

const runId = '11111111-1111-4111-8111-111111111111';
const triggerId = '22222222-2222-4222-8222-222222222222';
const recordId = '33333333-3333-4333-8333-333333333333';

function retainedReadingFixture() {
  const runDataKey = randomBytes(32);
  const retainedEnvelope = encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'workflow-run', contentRoot: randomBytes(32), dataKey: runDataKey, randomBytes }));
  const census = WorkflowRunRecipientCensusResponseV1Schema.parse({
    runId,
    ownerAccountId: 'account-1',
    visibleTeamId: null,
    encryptionMode: 'e2ee',
    access: 'owner',
    ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    dataEncryptionKey: retainedEnvelope,
    callerDataEncryptionKey: retainedEnvelope,
    recipients: [],
  });
  const index = WorkflowRunInvocationIndexV1Schema.parse({
    id: recordId,
    runId,
    sequence: '0',
    parentRecordId: null,
    memberOrdinal: '0',
    attempt: '0',
    contentRevision: '1',
    lifecycle: 'completed',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
  const reading = { at: 1_800_000_000_000, period: { from: 1_799_999_999_000, to: 1_800_000_000_000 }, outcome: 'crossed' as const, value: 721, limits: [500] };
  const progress = WorkflowProgressEnvelopeV1Schema.parse({
    kind: 'happier.workflow-progress.v1',
    blockKind: 'root',
    invocationPath: { blockId: '$root', scope: [] },
    attempt: '0',
    logicalInvocationRecordId: recordId,
    checkReading: reading,
  });
  const rootProgress = {
    index,
    contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'e2ee',
      runDataKey,
      randomBytes,
      binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId,
        sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
      progress,
    })),
  };
  return { census, rootProgress, runDataKey, reading, retainedEnvelope };
}

it('opens a retained encrypted check reading after the Account switches to plain mode', async () => {
  const fixture = retainedReadingFixture();
  const storage: WorkflowAccountRunActionDeps['storage'] = {
    execute: async operation => {
      if (operation.operation !== 'readings') throw new Error(`unexpected operation: ${operation.operation}`);
      return WorkflowRunReadingsResultV1Schema.parse({
        readingsByTriggerId: { [triggerId]: [{ runId, keyCensus: fixture.census, rootProgress: fixture.rootProgress }] },
      });
    },
  };
  const owner = createWorkflowAccountRunActionOwner({
    resolveAccountId: async () => 'account-1',
    storage,
    definitions: { get: async () => { throw new Error('not used'); } },
    resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
    resolveRetainedRunDataKeyOpener: async () => async envelope => envelope === fixture.retainedEnvelope ? fixture.runDataKey : null,
    normalizeAbsolutePath: directory => directory,
    randomBytes,
  });

  await expect(owner.readCheckHistory([triggerId])).resolves.toEqual(new Map([[triggerId, [{ runId, ...fixture.reading }]]]));
});
