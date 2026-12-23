import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasureReview';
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
import * as privateRepairBrokerModule from '@/sync/api/machines/privateRepairBroker';
import { createUiAccountLifecycleAction } from './accountLifecycleActionDeps';

const SERVER = 'srv-erasure-revocation';
const ACCOUNT = 'acc-erasure-revocation';

const connectedAccount = (accountId: string, extra: Record<string, unknown> = {}) => ({
  ref: { service: { pluginId: 'example.provider', localId: 'service' }, accountId },
  status: 'connected', authenticationModeId: null, revisionSemantics: 'revisioned',
  credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: true,
  configurationRevision: '1', scopes: [], ...extra,
});

// The Home profile and the Machine daemon are the system boundaries; the Account
// deletion lifecycle and its revocation decision stay real.
async function eraseWith(rows: unknown[], revoke: (account: unknown) => unknown, machineIds: readonly string[] = ['m-1'],
  preview: Record<string, unknown> = {}, progress: () => unknown = () => ({ pending: () => {}, update: () => {}, close: () => {} })) {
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
  vi.spyOn(deleteCurrentAccountModule, 'deleteCurrentAccount').mockResolvedValue({ status: 'deleted', unconfirmedExternalSteps: [] } as never);
  const daemon = vi.spyOn(connectedAccountDaemonModule, 'runConnectedAccountControlCommand')
    .mockImplementation(async params => revoke('account' in params.command ? params.command.account : null) as never);
  try {
    const action = createUiAccountLifecycleAction({
      accountId: ACCOUNT, serverId: SERVER, endpointUrl: 'https://erasure-revocation.example.test',
      credentials: { token: 't', secret: 's' },
      accountLifetime: { serverId: SERVER, accountId: ACCOUNT, scope: { serverId: SERVER, accountId: ACCOUNT }, isCurrent: () => true },
      assertCurrent: () => {},
      request: async (path: string) => path.startsWith(ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1)
        ? Response.json({ sharedEnvironments: [], erasureBlocked: false, managedResources: [], ...preview })
        : path === '/v1/account/profile' ? Response.json({ id: ACCOUNT, timestamp: 1, connectedAccountsV4: rows })
        : new Response('{}', { status: 404 }),
    } as never, async () => {});
    const result = await action({ actionId: 'account.delete' as never, input: { serverId: SERVER, accountId: ACCOUNT } as never,
      context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: SERVER, expectedAccountId: ACCOUNT } as never });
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
});

describe('Account deletion questions', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  // The Home that asks about a cloud resource, in its preview or in its refusal, and the Repair key it can't remove.
  it.each([
    { question: 'a cloud resource in the preview', answer: true }, { question: 'a cloud resource in the preview', answer: false },
    { question: 'a cloud resource in the refusal', answer: true }, { question: 'a cloud resource in the refusal', answer: false },
    { question: 'a Repair key that stays behind', answer: true }, { question: 'a Repair key that stays behind', answer: false },
  ])('shows one card at a time for $question (accepted: $answer)', async ({ question, answer }) => {
    const resource = createManagedResourceDependencyFixture();
    const repair = question === 'a Repair key that stays behind';
    let cards = 0;
    const cardsBehindQuestion: number[] = [];
    let shown: string[] = [];
    vi.spyOn(Modal, 'confirm').mockImplementation(async (_title, _message, options) => {
      cardsBehindQuestion.push(cards);
      shown = (options?.messageParagraphs ?? []).map(paragraph => paragraph.text);
      return answer;
    });
    vi.spyOn(privateRepairBrokerModule, 'bindMachineRepairBrokerAction').mockReturnValue((async () => null) as never);
    const erased = eraseWith([], () => null, [], {
      managedResources: question === 'a cloud resource in the preview' ? [resource] : [],
      ...(repair ? { repairCleanup: { machines: [{ machineId: 'm-1', state: 'active' }] } } : {}),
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
    if (!repair) expect(shown).toContain(t('managedCleanup.eraseReview'));
    const refusedFirst = question === 'a cloud resource in the refusal' ? 1 : 0;
    expect(cardsAtRequest).toEqual(Array(refusedFirst + (answer ? 1 : 0)).fill(1));
    // The finished card stays for the person to close; a stopped deletion leaves none.
    expect(cards).toBe(answer ? 1 : 0);
    if (answer) expect(outcome).toMatchObject({ ok: true, result: { status: 'deleted' } });
    else expect(outcome).toMatchObject({ ok: true, result: { status: 'cancelled' } });
  });
});
