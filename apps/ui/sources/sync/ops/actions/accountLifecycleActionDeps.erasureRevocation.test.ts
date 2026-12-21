import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasureReview';
import { storage } from '@/sync/domains/state/storage';
import * as currentAuthModule from '@/auth/context/currentAuth';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import * as connectedAccountDaemonModule from '@/sync/ops/connectedAccounts/connectedAccountDaemon';
import * as deleteCurrentAccountModule from '@/sync/api/account/deleteCurrentAccount';
import * as presentFirstKeyModule from '@/components/account/presentFirstKeyCredentialLifecycle';
import * as openProgressModule from '@/components/settings/account/openAccountDeletionProgress';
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
async function eraseWith(rows: unknown[], revoke: (account: unknown) => unknown, machineIds: readonly string[] = ['m-1']) {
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
  vi.spyOn(openProgressModule, 'openAccountDeletionProgress').mockReturnValue({ pending: () => {}, update: () => {}, close: () => {} } as never);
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
        ? Response.json({ sharedEnvironments: [], erasureBlocked: false, managedResources: [] })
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
