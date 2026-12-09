import { expect, it, vi } from 'vitest';

import { createInMemoryReviewRecordPortV1 } from '../reviews/reviewArtifactV1.testkit.js';
import { REVIEW_IMPORT_ACTION_ID_V1 } from './actionIds.js';
import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';
import { ReviewRoundBindingV1Schema } from '../reviews/reviewArtifactV1.js';
import { readRecord } from '../inputs/inputRecords.js';

it('refuses a saved Review import before starting a Run if the selected reviewer does not support imports', async () => {
  const records = createInMemoryReviewRecordPortV1();
  const launch = vi.fn<NonNullable<ActionExecutorDeps['executionRunStart']>>(async () => {
    throw new Error('Review import must not invoke a reviewer that cannot decode its document');
  });
  const executor = createActionExecutor({ reviewRecords: () => records, executionRunStart: launch,
    reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex', enabled: true,
      capabilities: { structuredNarration: true } }] }),
  });
  const result = await executor.execute(REVIEW_IMPORT_ACTION_ID_V1, { engineId: 'codex', document: '{"findings":[]}' }, {
    surface: 'cli', authority: 'present_user', executionRunTargetMachineId: 'machine-1',
  });
  expect(result).toMatchObject({ ok: false, errorCode: 'review_import_unsupported' });
  expect(launch).not.toHaveBeenCalled();
});

it('preserves the selected reviewer refusal before creating a saved Review round', async () => {
  const records = createInMemoryReviewRecordPortV1();
  const executor = createActionExecutor({
    reviewRecords: () => records,
    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'review-machine' }),
    reviewEnginesList: async () => ({ items: [{ value: 'deepsec', label: 'DeepSec', disabled: true,
      unavailableCode: 'plugin_disabled', capabilities: { structuredNarration: false, savedReviewImport: true } }] }),
    executionRunStart: async () => { throw new Error('Unavailable reviewers cannot start a Run'); },
  });
  const result = await executor.execute(REVIEW_IMPORT_ACTION_ID_V1, { engineId: 'deepsec', document: '{"findings":[]}' }, {
    surface: 'cli', authority: 'present_user', executionRunTargetMachineId: 'review-machine',
  });
  expect(result).toMatchObject({ ok: false, errorCode: 'plugin_disabled' });
  expect(records.readTransportCounts()).toMatchObject({ creates: 0 });
});

it('opens an ordinary requester-owned Review round for the imported result', async () => {
  const records = createInMemoryReviewRecordPortV1();
  const document = '{"findings":[],"private_marker":"An unpublished repository review"}';
  const observations: unknown[] = [];
  const executor = createActionExecutor({
    reviewRecords: () => records,
    observeActionExecution: event => { observations.push(event); },
    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'review-machine' }),
    reviewEnginesList: async () => ({ items: [{ value: 'deepsec', label: 'DeepSec', enabled: true,
      capabilities: { structuredNarration: false, savedReviewImport: true } }] }),
    executionRunStart: async (sessionId, input, options) => {
      expect(sessionId).toBeNull();
      expect(options?.targetMachineId).toBe('review-machine');
      expect(input).toMatchObject({ intent: 'review', retentionPolicy: 'ephemeral',
        intentInput: { savedReviewDocument: document } });
      const round = ReviewRoundBindingV1Schema.parse(readRecord(input.intentInput).reviewRound);
      expect(await records.read(round.reviewId)).toMatchObject({
        requestedBy: { actorKind: 'person', accountId: 'requester' },
        rounds: [{ ordinal: round.roundOrdinal, state: 'running' }],
      });
      return { runId: 'saved-review-run', callId: 'saved-review-call', sidechainId: 'saved-review-call' };
    },
  });
  const result = await executor.execute(REVIEW_IMPORT_ACTION_ID_V1, { engineId: 'deepsec', document }, {
    surface: 'cli', authority: 'present_user', runtimeAccountId: 'requester', executionRunTargetMachineId: 'review-machine',
  });
  expect(result).toMatchObject({
    ok: true, result: { results: [{ ok: true, result: { runId: 'saved-review-run' } }] },
  });
  expect(observations).toContainEqual(expect.objectContaining({ actionId: REVIEW_IMPORT_ACTION_ID_V1,
    input: { engineId: 'deepsec' } }));
  expect(JSON.stringify(observations)).not.toContain('An unpublished repository review');
});
