import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createServerAccountConnectionProbeHttpResponse } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
const serverFetch = vi.hoisted(() => vi.fn());
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
import { deleteCurrentAccount } from './deleteCurrentAccount';
import { createManagedResourceDependencyFixture } from '@/dev/testkit/fixtures/managedResourceDependencyFixtures';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { resolveActionExecutionFailureMessage, resolveActionExecutionFailureTitle } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { ACCOUNT_ERASURE_STORE_CANCELLATION_WARNING_V1 } from '@happier-dev/protocol/auth/accountErasure';
describe('deleteCurrentAccount', () => {
  beforeEach(async () => {
    await homes.reset();
    await homes.addHome({ name: 'Deletion Home', serverUrl: 'https://delete-account.test', accountId: 'account', active: true });
    serverFetch.mockReset();
    setRuntimeFetch((url, init) => createServerAccountConnectionProbeHttpResponse(new URL(String(url)).pathname)
      ?? serverFetch(String(url), init));
  });
  afterEach(async () => { resetRuntimeFetch(); await homes.reset(); });
  it('sends exact confirmation and accepts only typed success', async () => {
    serverFetch.mockResolvedValue(new Response(JSON.stringify({ status: 'deleted', unconfirmedExternalSteps: [] }), { status: 200 }));
    await expect(deleteCurrentAccount({ token: 'signed' })).resolves.toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
    expect(serverFetch).toHaveBeenCalledWith('https://delete-account.test/v1/auth/account/delete', expect.objectContaining({ body: JSON.stringify({ confirmation: 'DELETE' }) }));
    expect(new Headers(serverFetch.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe('Bearer signed');
  });
  it('sends store cancellation acknowledgment only when explicitly supplied', async () => {
    serverFetch.mockResolvedValue(Response.json({ status: 'deleted', unconfirmedExternalSteps: [] }));
    await deleteCurrentAccount({ token: 'signed' }, { storeCancellationAcknowledged: true });
    expect(serverFetch.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ confirmation: 'DELETE', storeCancellationAcknowledged: true }));
  });
  it('preserves direct API store review links on refusal', async () => {
    const storeCancellations = [{ store: 'play_store', url: 'https://play.google.com/store/account/subscriptions' }];
    serverFetch.mockResolvedValue(Response.json({ error: 'account_erasure_store_cancellation_review_required',
      warning: ACCOUNT_ERASURE_STORE_CANCELLATION_WARNING_V1,
      storeCancellations }, { status: 409 }));
    await expect(deleteCurrentAccount({ token: 'signed' })).rejects.toMatchObject({
      code: 'account_erasure_store_cancellation_review_required', status: 409,
      details: { storeCancellations },
    });
  });
  it('rejects PAT and malformed success responses', async () => {
    serverFetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'present_user_required' }), { status: 403 }));
    await expect(deleteCurrentAccount({ token: 'pat' })).rejects.toThrow('present_user_required');
    serverFetch.mockResolvedValueOnce(new Response(JSON.stringify({ status: 'pending' }), { status: 200 }));
    await expect(deleteCurrentAccount({ token: 'signed' })).rejects.toThrow('account_delete_invalid_response');
  });
  it.each(['account_erasure_transition_cleanup_pending', 'account_erasure_upload_pending'])('preserves %s as a typed refusal without reporting deletion', async code => {
    serverFetch.mockResolvedValue(new Response(JSON.stringify({ error: code }), { status: 409 }));
    await expect(deleteCurrentAccount({ token: 'signed' })).rejects.toMatchObject({
      code,
      status: 409,
    });
  });
  it('preserves the deployment blocker returned by Home', async () => {
    const code = 'account_erasure_deployment_cleanup_required';
    const details = { error: code, blocker: { reason: 'provider_resource', targetLinkId: 'target', targetKind: 'vercel' } };
    serverFetch.mockResolvedValueOnce(Response.json(details, { status: 409 }));
    await expect(deleteCurrentAccount({ token: 'signed' })).rejects.toMatchObject({ code, status: 409, details });
  });
  it('preserves the Home transaction timeout through the Action failure projection', async () => {
    // Captured Account deletion refusal: the generic Home error is outside the erasure result union.
    serverFetch.mockResolvedValue(Response.json({ error: 'database_transaction_timeout', statusCode: 503 }, { status: 503 }));
    const error = await deleteCurrentAccount({ token: 'signed' }).catch(error => error);
    expect(error).toMatchObject({ code: 'database_transaction_timeout', status: 503 });
    const failure = { ok: false, ...normalizeActionExecutorThrownError(error) };
    expect(failure).toMatchObject({
      errorCode: 'database_transaction_timeout',
      failureCause: { errorCode: 'database_transaction_timeout', httpStatus: 503 },
    });
    expect(resolveActionExecutionFailureTitle(failure, 'Deletion failed')).toBe(t('approvals.transientFailureTitle'));
    expect(resolveActionExecutionFailureMessage(failure, 'Deletion failed')).toBe(t('toolView.pending.unknownDescription'));
  });
  it('retains the strict safe resource review on refusal, then sends only explicitly reviewed manual expectations', async () => {
    const resource = createManagedResourceDependencyFixture();
    serverFetch.mockResolvedValueOnce(Response.json({ error: 'account_erasure_managed_resources_review_required', resources: [resource] }, { status: 409 }));
    await expect(deleteCurrentAccount({ token: 'signed' })).rejects.toMatchObject({
      code: 'account_erasure_managed_resources_review_required', status: 409, resources: [resource],
    });
    const disposition = { managedId: resource.managedId, expectedIntentRevision: resource.intentRevision,
      expectedAllocation: resource.allocation, expectedResource: resource.resource,
      expectedNativeOperationRef: resource.nativeOperationRef, expectedRecovery: resource.recovery, responsibility: 'manual' } as const;
    serverFetch.mockResolvedValueOnce(Response.json({ status: 'deleted', unconfirmedExternalSteps: [] }));
    await expect(deleteCurrentAccount({ token: 'signed' }, { managedResourceDispositions: [disposition] })).resolves.toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
    expect(serverFetch.mock.calls[1]?.[1]?.body).toBe(JSON.stringify({ confirmation: 'DELETE', managedResourceDispositions: [disposition] }));
  });
  it('does not expose malformed resource review bytes as an actionable dependency', async () => {
    const resource = createManagedResourceDependencyFixture();
    serverFetch.mockResolvedValueOnce(Response.json({ error: 'account_erasure_managed_resources_review_required',
      resources: [{ ...resource, credential: 'must-not-be-disclosed' }] }, { status: 409 }));
    const rejected = deleteCurrentAccount({ token: 'signed' });
    await expect(rejected).rejects.toMatchObject({ code: 'account_delete_failed' });
    await expect(rejected).rejects.not.toHaveProperty('resources');
  });
});
