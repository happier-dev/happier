import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { ACCOUNT_ERASURE_HTTP_PATH_V1, AccountErasureRequestV1Schema } from '@happier-dev/protocol/auth/accountErasure';
import { createBrokerPressSigningInputV1, verifyBrokerOwnerSignatureV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, ACCOUNT_ERASURE_RENTAL_CLOSE_PREVIEW_QUERY_V1,
  ACCOUNT_ERASURE_TEAM_CONTENT_ITEMS_DETAIL_V1, ACCOUNT_ERASURE_TEAM_CONTENT_LOSS_DETAIL_V1 } from '@happier-dev/protocol/auth/accountErasureReview';
import { storage } from '@/sync/domains/state/storage';
import * as currentAuthModule from '@/auth/context/currentAuth';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import * as connectedAccountDaemonModule from '@/sync/ops/connectedAccounts/connectedAccountDaemon';
import * as deleteCurrentAccountModule from '@/sync/api/account/deleteCurrentAccount';
import * as presentFirstKeyModule from '@/components/account/presentFirstKeyCredentialLifecycle';
import * as openProgressModule from '@/components/settings/account/openAccountDeletionProgress';
import { Modal } from '@/modal';
import { t } from '@/text';
import { createManagedResourceDependencyFixture } from '@/dev/testkit/fixtures/managedResourceDependencyFixtures';
import { createUiAccountLifecycleAction } from './accountLifecycleActionDeps';

const SERVER = 'srv-erasure-revocation';
const ACCOUNT = 'acc-erasure-revocation';
const HOME = 'srv_original_home';
const recoverySecret = new Uint8Array(32).fill(28);

const connectedAccount = (accountId: string, extra: Record<string, unknown> = {}) => ({
  ref: { service: { pluginId: 'example.provider', localId: 'service' }, accountId },
  status: 'connected', authenticationModeId: null, revisionSemantics: 'revisioned',
  credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: true,
  configurationRevision: '1', scopes: [], ...extra,
});

// The Home profile and the Machine daemon are the system boundaries; the Account
// deletion lifecycle and its revocation decision stay real.
async function eraseWith(rows: unknown[], revoke: (account: unknown) => unknown, machineIds: readonly string[] = ['m-1'],
  preview: Record<string, unknown> = {}, progress: () => unknown = () => ({ pending: () => {}, update: () => {}, close: () => {} }),
  confirmation: Record<string, unknown> = {},
  wire?: (path: string, init?: RequestInit) => Response | undefined) {
  const previous = storage.getState().machineListByServerId;
  storage.setState({ machineListByServerId: { ...previous, [SERVER]: machineIds.map(id => ({ id })) as never } });
  // Device credential store boundary: deletion records native erasure under the Home's stored keys, which this
  // harness does not seed (the shared test platform is not web). The deletion lifecycle above it stays real.
  vi.spyOn(TokenStorage, 'rememberNativeConfirmedAccountErasure').mockResolvedValue();
  vi.spyOn(currentAuthModule, 'getCurrentAuth').mockReturnValue({
    logout: async (options?: { beforeMutation?: () => Promise<void> }) => { await options?.beforeMutation?.(); return { kind: 'completed' }; },
  } as never);
  vi.spyOn(presentFirstKeyModule, 'presentFirstKeyCredentialLifecycle').mockImplementation(async ({ run, onCompleted }) => {
    await run();
    onCompleted?.();
    return { kind: 'completed' } as never;
  });
  vi.spyOn(openProgressModule, 'openAccountDeletionProgress').mockImplementation(progress as never);
  if (!wire) vi.spyOn(deleteCurrentAccountModule, 'deleteCurrentAccount').mockResolvedValue({ status: 'deleted', unconfirmedExternalSteps: [] } as never);
  const daemon = vi.spyOn(connectedAccountDaemonModule, 'runConnectedAccountControlCommand')
    .mockImplementation(async params => revoke('account' in params.command ? params.command.account : null) as never);
  try {
    const action = createUiAccountLifecycleAction({
      accountId: ACCOUNT, serverId: SERVER, endpointUrl: 'https://erasure-revocation.example.test',
      credentials: { token: createAccountTokenForTests(ACCOUNT, { currentAccount: true }),
        secret: encodeBase64(recoverySecret, 'base64url') },
      serverIdentityId: HOME,
      resolveAccountMode: async () => 'e2ee',
      accountLifetime: { serverId: SERVER, accountId: ACCOUNT, scope: { serverId: SERVER, accountId: ACCOUNT }, isCurrent: () => true },
      assertCurrent: () => {},
      readArtifactHeaders: async () => [],
      request: async (path: string, init?: RequestInit) => wire?.(path, init) ?? (path.startsWith(ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1)
        ? Response.json({ sharedEnvironments: [], erasureBlocked: false, managedResources: [], ...preview })
        : path === '/v1/account/profile' ? Response.json({ id: ACCOUNT, timestamp: 1, connectedAccountsV4: rows })
        : new Response('{}', { status: 404 })),
    } as never, async () => {});
    const result = await action({ actionId: 'account.delete' as never, input: { serverId: SERVER, accountId: ACCOUNT } as never,
      context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: SERVER, expectedAccountId: ACCOUNT, ...confirmation } as never });
    return { result, daemon };
  } finally {
    storage.setState({ machineListByServerId: previous });
  }
}

describe('Account deletion upstream revocation notice', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('stays silent for API-key and token credentials and never asks a Machine to revoke them', async () => {
    const { result, daemon } = await eraseWith([
      connectedAccount('cursor-key', { accessMode: 'apiKey' }),
      connectedAccount('bot-token', { kind: 'token' }),
    ], () => { throw new Error('no provider grant to revoke'); }, []);
    expect(result).toEqual({ ok: true, result: { status: 'deleted', unconfirmedExternalSteps: [] } });
    expect(daemon).not.toHaveBeenCalled();
  });

  it('stays silent when the OAuth provider confirmed revocation, beside an API-key account', async () => {
    const { result, daemon } = await eraseWith([
      connectedAccount('grant', { kind: 'oauth' }), connectedAccount('cursor-key', { accessMode: 'apiKey' }),
    ], account => ({ status: 'remoteOnly', remoteStatus: 'remoteRevoked', account }));
    expect(result).toEqual({ ok: true, result: { status: 'deleted', unconfirmedExternalSteps: [] } });
    expect(daemon).toHaveBeenCalledOnce();
  });

  it.each([
    ['the provider cannot revoke remotely', { status: 'remoteOnly', remoteStatus: 'remoteUnsupported' }],
    ['the revocation outcome is unknown', { status: 'outcomeUnknown' }],
    ['no Machine can attempt the revocation', null],
  ])('warns when %s for a connected OAuth grant', async (_label, outcome) => {
    const { result } = await eraseWith([connectedAccount('grant', { kind: 'oauth' }), connectedAccount('cursor-key', { accessMode: 'apiKey' })],
      account => ({ ...outcome, account }), outcome ? ['m-1'] : []);
    expect(result).toMatchObject({ ok: true, result: { status: 'deleted', manualRevokeNotice: expect.any(String) } });
  });

  it.each(['decline', 'agree', 'already-reviewed', 'waived'] as const)('handles Team item consent (%s) before revoking OAuth', async scenario => {
    const item = { artifactId: 'private-runbook', teamId: 'team', kind: null };
    const steps: string[] = [];
    const asks = vi.spyOn(Modal, 'confirm').mockImplementation(async () => {
      steps.push('question');
      return scenario !== 'decline';
    });
    const waived = scenario === 'waived';
    const consent = waived ? { actionsSettings: { v: 1, approvalWaivedSurfaces: { [ACCOUNT_DELETE_ACTION_ID_V1]: ['ui'] } } }
      : scenario === 'already-reviewed' ? { accountErasureConsent: { reviewedTeamArtifactIds: [item.artifactId] } } : {};
    const { result } = await eraseWith([connectedAccount('grant', { kind: 'oauth' })], account => {
      steps.push('revoke');
      return { status: 'remoteOnly', remoteStatus: 'remoteRevoked', account };
    }, ['m-1'], {}, undefined, consent, (path, init) => {
      const { pathname, searchParams } = new URL(path, 'https://erasure-revocation.example.test');
      if (pathname === ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1) {
        if (searchParams.has('rentalClose')) steps.push('preview');
        const requestedItems = searchParams.get('teamContentLoss') === ACCOUNT_ERASURE_TEAM_CONTENT_LOSS_DETAIL_V1
          && searchParams.get('teamContentItems') === ACCOUNT_ERASURE_TEAM_CONTENT_ITEMS_DETAIL_V1;
        return Response.json({ sharedEnvironments: [], managedResources: [], erasureBlocked: false,
          ...(requestedItems ? { teamEnvironmentsLosingContent: [{ artifactId: item.artifactId, teamName: 'On-call' }] } : {}) });
      }
      if (path !== ACCOUNT_ERASURE_HTTP_PATH_V1) return;
      const body = AccountErasureRequestV1Schema.parse(JSON.parse(String(init?.body)));
      if (!body.reviewedTeamArtifactIds?.includes(item.artifactId)) {
        steps.push('refused');
        return Response.json({ error: 'artifact_key_handoff_required', items: [item] }, { status: 409 });
      }
      steps.push('deleted');
      return Response.json({ status: 'deleted', unconfirmedExternalSteps: [] });
    });

    expect(steps).toEqual({
      decline: ['preview', 'refused', 'question'],
      agree: ['preview', 'refused', 'question', 'preview', 'revoke', 'deleted'],
      'already-reviewed': ['preview', 'revoke', 'deleted'],
      waived: ['preview', 'revoke', 'refused', 'question', 'deleted'],
    }[scenario]);
    expect(asks).toHaveBeenCalledTimes(scenario === 'already-reviewed' ? 0 : 1);
    expect(result).toEqual({ ok: true, result: scenario === 'decline' ? { status: 'cancelled' }
      : { status: 'deleted', unconfirmedExternalSteps: [] } });
  });

  it.each([{ reviewed: false }, { reviewed: true }])(
    'revokes a grant beside a store subscription only after the person reviewed it (reviewed: $reviewed)', async ({ reviewed }) => {
      const storeCancellations = [{ store: 'app_store', url: 'https://apps.apple.com/account/subscriptions' }];
      const erased = eraseWith([connectedAccount('grant', { kind: 'oauth' })],
        account => ({ status: 'remoteOnly', remoteStatus: 'remoteRevoked', account }), ['m-1'], { storeCancellations }, undefined,
        reviewed ? { presentUserConfirmation: { actionId: 'account.delete', accountErasureStoreCancellationReviewed: true } } : {});
      // The Home refuses a deletion whose store subscription nobody has reviewed.
      vi.mocked(deleteCurrentAccountModule.deleteCurrentAccount).mockImplementation(async (_credentials, options) => {
        if (!options?.storeCancellationAcknowledged) throw new Error('account_erasure_store_cancellation_review_required');
        return { status: 'deleted', unconfirmedExternalSteps: [] };
      });
      const outcome = await erased.then(({ result }) => result, (error: unknown) => error);

      expect(connectedAccountDaemonModule.runConnectedAccountControlCommand).toHaveBeenCalledTimes(reviewed ? 1 : 0);
      if (reviewed) expect(outcome).toEqual({ ok: true, result: { status: 'deleted', unconfirmedExternalSteps: [] } });
      else expect(outcome).toMatchObject({ message: 'account_erasure_store_cancellation_review_required' });
    });
});

describe('Account deletion questions', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('sends one proof over the exact Broker rental set and deadline in the existing deletion request', async () => {
    const first = '4b9e8ba0-7154-42f3-af0d-3e799c2bf0b1';
    const second = 'b17961a7-6adb-4d01-a1a2-d78907f6048f';
    const lowDigest = encodeBase64(new Uint8Array(32).fill(1), 'base64url');
    const highDigest = encodeBase64(new Uint8Array(32).fill(2), 'base64url');
    const expiresAt = Date.now() + 60 * 60_000;
    const asks = vi.spyOn(Modal, 'confirm');
    const posts: unknown[] = [];
    const { result } = await eraseWith([], () => null, [], {}, undefined, {}, (path, init) => {
      const { pathname, searchParams } = new URL(path, 'https://erasure-revocation.example.test');
      if (pathname === ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1
        && searchParams.get('rentalClose') === ACCOUNT_ERASURE_RENTAL_CLOSE_PREVIEW_QUERY_V1.rentalClose) {
        return Response.json({ sharedEnvironments: [], managedResources: [], erasureBlocked: false, rentalClose: {
          kind: 'sign', brokerId: 'private-broker', expiresAt,
          rentals: [{ managedId: first, entryDigest: highDigest }, { managedId: second, entryDigest: lowDigest }],
        } });
      }
      if (path !== ACCOUNT_ERASURE_HTTP_PATH_V1) return;
      posts.push(JSON.parse(String(init?.body)));
      return Response.json({ status: 'deleted', unconfirmedExternalSteps: [] });
    });
    expect(result).toMatchObject({ ok: true, result: { status: 'deleted' } });
    expect(asks).not.toHaveBeenCalled();
    expect(posts).toHaveLength(1);
    const { rentalPress } = AccountErasureRequestV1Schema.parse(posts[0]);
    expect(rentalPress?.input).toEqual({ kind: 'rental-control', command: 'close', managedIds: [first, second] });
    if (!rentalPress) throw new Error('Expected the installed Account to sign its rentals');
    const { request, signature } = rentalPress.press;
    expect(request).toMatchObject({ actionId: ACCOUNT_DELETE_ACTION_ID_V1, brokerId: 'private-broker', homeId: HOME, expiresAt,
      requester: { accountId: ACCOUNT, sessionId: null }, entries: [{ entryDigest: lowDigest }, { entryDigest: highDigest }],
      inputDigest: computeActionInputApprovalDigestV1(ACCOUNT_DELETE_ACTION_ID_V1, rentalPress.input),
    });
    const key = encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)), 'base64url');
    await expect(verifyBrokerOwnerSignatureV1(key, signature, createBrokerPressSigningInputV1(request))).resolves.toBe(true);
  });

  // The Home that asks about a cloud resource, in its preview or in its refusal.
  it.each([
    { question: 'a cloud resource in the preview', answer: true }, { question: 'a cloud resource in the preview', answer: false },
    { question: 'a cloud resource in the refusal', answer: true }, { question: 'a cloud resource in the refusal', answer: false },
  ])('shows one card at a time for $question (accepted: $answer)', async ({ question, answer }) => {
    const resource = createManagedResourceDependencyFixture();
    let cards = 0;
    const cardsBehindQuestion: number[] = [];
    let shown: string[] = [];
    vi.spyOn(Modal, 'confirm').mockImplementation(async (_title, _message, options) => {
      cardsBehindQuestion.push(cards);
      shown = (options?.messageParagraphs ?? []).map(paragraph => paragraph.text);
      return answer;
    });
    const erased = eraseWith([], () => null, [], {
      managedResources: question === 'a cloud resource in the preview' ? [resource] : [],
    }, () => {
      cards += 1;
      let open = true;
      return { pending: () => {}, update: () => {}, close: () => { if (open) cards -= 1; open = false; } };
    });
    const cardsAtRequest: number[] = [];
    vi.mocked(deleteCurrentAccountModule.deleteCurrentAccount).mockImplementation(async (_credentials, options) => {
      cardsAtRequest.push(cards);
      if (question === 'a cloud resource in the refusal' && !options?.managedResourceDispositions) {
        throw new deleteCurrentAccountModule.AccountErasureManagedResourcesReviewRequiredError([resource]);
      }
      return { status: 'deleted', unconfirmedExternalSteps: [] };
    });
    const outcome = await erased.then(({ result }) => result, (error: unknown) => error);

    expect(cardsBehindQuestion).toEqual([0]);
    expect(shown).toContain(t('managedCleanup.eraseReview'));
    const refusedFirst = question === 'a cloud resource in the refusal' ? 1 : 0;
    expect(cardsAtRequest).toEqual(Array(refusedFirst + (answer ? 1 : 0)).fill(1));
    // The finished card stays for the person to close; a stopped deletion leaves none.
    expect(cards).toBe(answer ? 1 : 0);
    if (answer) expect(outcome).toMatchObject({ ok: true, result: { status: 'deleted' } });
    else expect(outcome).toMatchObject({ ok: true, result: { status: 'cancelled' } });
  });
});
