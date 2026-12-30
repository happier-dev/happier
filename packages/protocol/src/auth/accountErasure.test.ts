import { describe, expect, it } from 'vitest';
import { ACCOUNT_LIFECYCLE_ACTION_OUTPUT_SCHEMAS } from '../actions/accountLifecycleActionFamily.js';
import { AccountErasurePreviewResponseV1Schema, deploymentTargetKindLabelV1, openAccountErasureReviewV1 } from './accountErasureReview.js';
import { ACCOUNT_ERASURE_STORE_CANCELLATION_WARNING_V1, AccountErasureErrorV1Schema, AccountErasureRequestV1Schema, AccountErasureResponseV1Schema } from './accountErasure.js';
describe('AccountErasureRequestV1Schema', () => {
  it('accepts only exact confirmation and no Account selector', () => {
    expect(AccountErasureRequestV1Schema.parse({ confirmation: 'DELETE' })).toEqual({ confirmation: 'DELETE' });
    expect(AccountErasureRequestV1Schema.safeParse({ confirmation: 'delete' }).success).toBe(false);
    expect(AccountErasureRequestV1Schema.safeParse({ confirmation: 'DELETE', accountId: 'other' }).success).toBe(false);
  });
});

describe('store cancellation review', () => {
  it('accepts explicit acknowledgment while preserving old DELETE requests', () => {
    expect(AccountErasureRequestV1Schema.parse({ confirmation: 'DELETE' })).toEqual({ confirmation: 'DELETE' });
    expect(AccountErasureRequestV1Schema.parse({ confirmation: 'DELETE', storeCancellationAcknowledged: true }))
      .toEqual({ confirmation: 'DELETE', storeCancellationAcknowledged: true });
    expect(AccountErasureRequestV1Schema.safeParse({ confirmation: 'DELETE', storeCancellationAcknowledged: false }).success).toBe(false);
  });
  it('carries every store cancellation link in the typed refusal', () => {
    expect(AccountErasureErrorV1Schema.parse({
      error: 'account_erasure_store_cancellation_review_required',
      warning: ACCOUNT_ERASURE_STORE_CANCELLATION_WARNING_V1,
      storeCancellations: [{ store: 'play_store', url: 'https://play.google.com/store/account/subscriptions' }],
    })).toMatchObject({ error: 'account_erasure_store_cancellation_review_required',
      storeCancellations: [{ store: 'play_store' }] });
  });
});

describe('Account erasure completion', () => {
  it('distinguishes confirmed physical deletion from unfinished outside cleanup', () => {
    const deleted = { status: 'deleted', unconfirmedExternalSteps: ['billing', 'backup_vault'] };
    expect(AccountErasureResponseV1Schema.parse(deleted)).toEqual(deleted);
    const localCleanupPending = { ...deleted, status: 'deleted_cleanup_pending', manualRevokeNotice: 'Review connected providers' };
    expect(ACCOUNT_LIFECYCLE_ACTION_OUTPUT_SCHEMAS['account.delete'].parse(localCleanupPending)).toEqual(localCleanupPending);
    expect(AccountErasureResponseV1Schema.safeParse({ status: 'deleted' }).success).toBe(false);
    expect(AccountErasureResponseV1Schema.safeParse({
      status: 'deleted', unconfirmedExternalSteps: ['arbitrary provider error'],
    }).success).toBe(false);
  });
});

it('names three Production apps and two targets of one Environment apart, and survives unreadable names', async () => {
  const ref = (contentArtifactId: string) => ({ contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 });
  const computer = (id: string, projectName: string) => ({ environmentId: id, targetLinkId: `${id}-link`, targetKind: 'ownServer',
    place: 'computer', machineIds: ['machine-1'], projectName, environmentContent: ref(id), targetContent: ref(`${id}-link`) });
  const platform = (targetLinkId: string, targetKind: string) => ({ environmentId: 'c', targetLinkId, targetKind,
    place: 'platform', projectName: 'Docs', environmentContent: ref('c'), targetContent: ref(targetLinkId) });
  const preview = AccountErasurePreviewResponseV1Schema.parse({ sharedEnvironments: [], remainingDeployments: [
    computer('a', 'Shop'), computer('b', 'Blog'), platform('web', 'vercel'), platform('db', 'neon')] });
  const header = (artifactId: string, kind: string, title: string) => ({ artifactId,
    revision: { headerVersion: 1, bodyVersion: 1 }, header: { kind, title } });
  const review = await openAccountErasureReviewV1(preview, async () => [
    ...['a', 'b', 'c'].map(id => header(id, 'deployment-environment.v1', 'Production')),
    // Creating an Environment gives its first target the Environment's own title.
    ...['a-link', 'b-link', 'web'].map(id => header(id, 'deployment-target-link.v1', 'Production')),
    header('db', 'deployment-target-link.v1', 'docs-db')]);
  if ('ok' in review) throw new Error('Expected a review');
  expect(review.remainingDeployments?.map(({ name, targetKind, machineIds }) => [name, targetKind, machineIds])).toEqual([
    ['Shop · Production', 'ownServer', ['machine-1']], ['Blog · Production', 'ownServer', ['machine-1']],
    ['Docs · Production', 'vercel', undefined], ['Docs · Production · docs-db', 'neon', undefined]]);
  expect(deploymentTargetKindLabelV1('cloudflare-workers')).toBe('Cloudflare Workers');
  const unreadable = await openAccountErasureReviewV1(preview, async () => []);
  if ('ok' in unreadable) throw new Error('Expected a review');
  expect(unreadable.remainingDeployments?.map(row => row.name)).toEqual(['Shop', 'Blog', 'Docs', 'Docs']);
});

it('keeps readable shared Environments and store links when another Environment title cannot be opened', async () => {
  const preview = AccountErasurePreviewResponseV1Schema.parse({
    sharedEnvironments: ['open', 'locked'].map(id => ({
      environmentId: id, projectName: 'Docs', memberCount: 2, memberNames: ['Ada Reader'],
      contentArtifactId: id, contentHeaderVersion: 1, contentBodyVersion: 1,
    })),
    sharedEnvironmentsUnavailable: false,
    storeCancellations: [{ store: 'play_store', url: 'https://play.google.com/store/account/subscriptions' }],
  });
  const review = await openAccountErasureReviewV1(preview, async () => [{
    artifactId: 'open', revision: { headerVersion: 1, bodyVersion: 1 },
    header: { kind: 'deployment-environment.v1', title: 'Production' },
  }]);
  expect(review).toEqual({
    sharedEnvironments: [{ environmentId: 'open', name: 'Production', memberCount: 2 }],
    sharedEnvironmentDetails: { unavailable: true, environments: [{ environmentId: 'open', projectName: 'Docs', memberNames: ['Ada Reader'] }] },
    storeCancellations: preview.storeCancellations,
  });
});
