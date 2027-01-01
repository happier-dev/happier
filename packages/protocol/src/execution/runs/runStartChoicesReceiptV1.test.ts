import { describe, expect, it } from 'vitest';
import { ConnectedServiceBindingsV2Schema } from '../../connect/connectedServiceBindings.js';
import { prepareBorrowedBackgroundRunModelV1 } from './borrowedPoolModelV1.js';
import { openRunStartChoicesReceiptV1, readWorkflowRunStartRecipientV1, sealRunStartChoicesReceiptV1,
  prepareBorrowedReviewRoundModelV1, readReviewRoundStartSelectionV1, sealReviewRunnerChoiceV1 } from './runStartChoicesReceiptV1.js';
import { deriveExecutionRunIdFromActionRequestId } from './runPrimitives.js';

describe('Review round start selection', () => {
  const contentRoot = new Uint8Array(32).fill(7);
  const admission = { serverIdentityId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installation',
    requestId: 'request-first-round' } as unknown as Parameters<typeof sealReviewRunnerChoiceV1>[1];
  const scope = { ...admission, runId: deriveExecutionRunIdFromActionRequestId(admission.requestId) };
  const receipt = sealReviewRunnerChoiceV1(contentRoot, admission, { kind: 'engine', engineId: 'agent:codex' },
    length => new Uint8Array(length).fill(3), { cwd: '/first', promptStack: [] });

  it('keeps the earlier folder when the person changes nothing about it', () => {
    const next = readReviewRoundStartSelectionV1(contentRoot, scope, receipt, { kind: 'engine', engineId: 'agent:claude' });
    expect(next?.start).toEqual({ cwd: '/first', promptStack: [] });
    expect(next?.input).toMatchObject({ cwd: '/first' });
  });

  it('uses the folder a newly chosen reviewer brings', () => {
    const next = readReviewRoundStartSelectionV1(contentRoot, scope, receipt,
      { kind: 'engine', engineId: 'agent:claude', cwd: '/second' });
    expect(next?.start.cwd).toBe('/second');
    expect(next?.input).toMatchObject({ cwd: '/second' });
  });

  it.each([true, false])('keeps the neighboring named Account choice when borrowing a Team model (saved=%s)', async saved => {
    const neighborService = 'happier.agent.codex/openai';
    const neighbor = ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {
      [neighborService]: { source: 'connected', selection: 'profile', profileId: 'my-account' },
    } });
    const round = readReviewRoundStartSelectionV1(contentRoot, scope, receipt, { kind: 'engine', engineId: 'agent:codex',
      connectedServices: ['happier.agent.codex/openai-codex:group:review-pool', neighborService] });
    if (!round) throw new Error('Expected the new reviewer');
    const prepare = prepareBorrowedReviewRoundModelV1(round, input => prepareBorrowedBackgroundRunModelV1(input, {
      readDefault: async () => saved ? neighbor : null,
      readPoolMember: async () => ({ kind: 'shared', poolName: 'Review pool',
        teamCredential: { teamId: 'team', resourceId: 'round-offer' } }),
      selectBorrowedPoolModel: async ({ teamId, resourceId }, agent) => ({ kind: 'team_credential_provider_model',
        teamId, resourceId, agentTargetKey: agent.key, modelId: 'review-model', expectedResourceRevision: 1, deliveryMode: 'brokered' }),
    }));
    if (!saved) {
      await expect(prepare).rejects.toMatchObject({ errorCode: 'connected_service_run_materialization_failed' });
      return;
    }
    const selected = await prepare;
    expect(selected.requestReviewer).toMatchObject({ connectedServices: neighbor, teamCredentialModel: { modelId: 'review-model' } });
    expect(selected.selection.input.connectedServices).toEqual(neighbor);
  });
});


describe('Workflow Run start recipient', () => {
  const accountRoot = new Uint8Array(32).fill(7);
  const scope = { serverIdentityId: 'home', accountId: 'requester', machineId: 'computer',
    installationId: 'installation', runId: 'run' };
  const nonce = (length: number) => new Uint8Array(length).fill(4);
  const recipient = { custodianAccountId: 'owner', pin: { machineId: scope.machineId,
    installationKeyFingerprint: 'a'.repeat(43), installationXWingKeyFingerprint: 'b'.repeat(43) } };

  it('can only open its authenticated pin for the Account, Run and installation that started it', () => {
    const receipt = sealRunStartChoicesReceiptV1(accountRoot, scope, [], nonce, recipient);
    expect(openRunStartChoicesReceiptV1(accountRoot, scope, receipt)).toEqual([]);
    expect(readWorkflowRunStartRecipientV1(accountRoot, scope, receipt)).toEqual(recipient);
    for (const change of [{ runId: 'other' }, { installationId: 'replacement' },
      { accountId: 'owner' }, { serverIdentityId: 'different-home' }]) {
      expect(readWorkflowRunStartRecipientV1(accountRoot, { ...scope, ...change }, receipt)).toBeNull();
    }
    expect(readWorkflowRunStartRecipientV1(new Uint8Array(32).fill(9), scope, receipt)).toBeNull();
  });

  it('still reads stored receipts that have choices alone without inferring a recipient', () => {
    const receipt = sealRunStartChoicesReceiptV1(accountRoot, scope, [{ reviewId: 'review' }], nonce);
    expect(openRunStartChoicesReceiptV1(accountRoot, scope, receipt)).toEqual([{ reviewId: 'review' }]);
    expect(readWorkflowRunStartRecipientV1(accountRoot, scope, receipt)).toBeNull();
  });
});
