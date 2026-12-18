import { describe, expect, it } from 'vitest';
import { ACCOUNT_LIFECYCLE_ACTION_OUTPUT_SCHEMAS } from '../actions/accountLifecycleActionFamily.js';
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
    const deleted = { status: 'deleted', unconfirmedExternalSteps: ['billing', 'private_repair'] };
    expect(AccountErasureResponseV1Schema.parse(deleted)).toEqual(deleted);
    const localCleanupPending = { ...deleted, status: 'deleted_cleanup_pending', manualRevokeNotice: 'Review connected providers' };
    expect(ACCOUNT_LIFECYCLE_ACTION_OUTPUT_SCHEMAS['account.delete'].parse(localCleanupPending)).toEqual(localCleanupPending);
    expect(AccountErasureResponseV1Schema.safeParse({ status: 'deleted' }).success).toBe(false);
    expect(AccountErasureResponseV1Schema.safeParse({
      status: 'deleted', unconfirmedExternalSteps: ['arbitrary provider error'],
    }).success).toBe(false);
  });
});
