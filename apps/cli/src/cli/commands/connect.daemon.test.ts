import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';

const {
  authenticateMock,
  controlMock,
  createClientMock,
  ensureMachineIdMock,
  openBrowserMock,
  promptInputMock,
  promptSecretInputMock,
} = vi.hoisted(() => {
  const authenticate = vi.fn();
  const control = vi.fn();
  return {
    authenticateMock: authenticate,
    controlMock: control,
    createClientMock: vi.fn(() => ({
      authenticate,
      control,
      // Contribution discovery reads the same catalog fixture the command projects.
      readContributions: async () => (await import('@/plugins/projection/registry/createResolvedContributionRegistry'))
        .resolveMergedContributionRegistry({}),
      dispose: async () => undefined,
    })),
    ensureMachineIdMock: vi.fn(async () => ({ machineId: 'machine-1' })),
    openBrowserMock: vi.fn(async () => true),
    promptInputMock: vi.fn(),
    promptSecretInputMock: vi.fn(),
  };
});

vi.mock('@/persistence', () => ({
  readStoredCredentials: vi.fn(async () => ({
    token: 'test-token',
    encryption: null,
  })),
}));

vi.mock('@/ui/auth', () => ({
  ensureMachineIdForCredentials: ensureMachineIdMock,
}));

vi.mock('@/ui/openBrowser', () => ({
  openBrowser: openBrowserMock,
}));

vi.mock('@/terminal/prompts/promptInput', () => ({
  promptInput: promptInputMock,
  promptSecretInput: promptSecretInputMock,
}));

vi.mock('@/utils/time', () => ({
  delay: vi.fn(async () => undefined),
}));

vi.mock('./connect/connectedAccountDaemonClient', () => ({
  createConnectedAccountDaemonClient: createClientMock,
}));

vi.mock('@/plugins/projection/registry/createResolvedContributionRegistry', () => ({
  resolveMergedContributionRegistry: vi.fn(async () => ({
    catalogEntriesById: {},
    agentDefinitionsById: new Map(),
    connectedAccountDescriptors: [
      {
        pluginId: 'happier.scm.forge.github',
        provenance: 'first_party',
        source: { kind: 'bundled' },
        definition: {
          id: 'github-account',
          title: 'GitHub account',
          authentication: {
            defaultModeId: 'fine-grained-pat',
            modes: [{
              id: 'fine-grained-pat',
              kind: 'manual',
              outcomeReconciliation: 'none',
              fields: [{
                id: 'token',
                title: 'Fine-grained personal access token',
                schema: { type: 'string', minLength: 1 },
                secret: true,
              }],
            }],
          },
          capabilities: ['scmHostingToken'],
        },
      },
      {
        pluginId: 'happier.agent.codex',
        provenance: 'first_party',
        source: { kind: 'bundled' },
        definition: {
          id: 'openai-codex',
          title: 'Codex',
          authentication: {
            defaultModeId: 'oauth',
            modes: [{
              id: 'oauth',
              kind: 'oauthAuthorizationCode',
              callbackUrl: 'http://127.0.0.1:1455/callback',
              scopes: ['openid'],
              pkce: 'required',
              outcomeReconciliation: 'none',
            }],
          },
        },
      },
    ],
  })),
}));

const GITHUB_SERVICE = Object.freeze({
  pluginId: 'happier.scm.forge.github',
  localId: 'github-account',
});
const CODEX_SERVICE = Object.freeze({
  pluginId: 'happier.agent.codex',
  localId: 'openai-codex',
});

function describedGithub(accounts: readonly unknown[] = []) {
  return {
    status: 'described' as const,
    service: GITHUB_SERVICE,
    descriptor: {
      id: 'github-account',
      title: 'GitHub account',
      authentication: {
        defaultModeId: 'fine-grained-pat',
        modes: [{
          id: 'fine-grained-pat',
          kind: 'manual',
          outcomeReconciliation: 'none',
          fields: [{
            id: 'token',
            title: 'Fine-grained personal access token',
            schema: { type: 'string', minLength: 1 },
            secret: true,
          }],
        }],
      },
      capabilities: ['scmHostingToken'],
    },
    generation: 'generation-1',
    immutableGenerationId: 'artifact-1',
    accounts,
  };
}

function describedCodex(
  outcomeReconciliation: 'none' | 'providerCheck' = 'none',
) {
  return {
    status: 'described' as const,
    service: CODEX_SERVICE,
    descriptor: {
      id: 'openai-codex',
      title: 'Codex',
      authentication: {
        defaultModeId: 'oauth',
        modes: [{
          id: 'oauth',
          kind: 'oauthAuthorizationCode',
          callbackUrl: 'http://127.0.0.1:1455/callback',
          scopes: ['openid'],
          pkce: 'required',
          outcomeReconciliation,
        }],
      },
    },
    generation: 'generation-1',
    immutableGenerationId: 'artifact-1',
    accounts: [],
  };
}

describe('handleConnectCommand daemon facade', () => {
  beforeEach(() => {
    authenticateMock.mockResolvedValue({ status: 'cancelled', attemptId: 'attempt-1' });
  });
  afterEach(() => {
    authenticateMock.mockReset();
    controlMock.mockReset();
    createClientMock.mockClear();
    ensureMachineIdMock.mockClear();
    openBrowserMock.mockClear();
    promptInputMock.mockReset();
    promptSecretInputMock.mockReset();
    vi.restoreAllMocks();
  });

  it('reconnects one exact qualified account without sending a mode id', async () => {
    controlMock.mockResolvedValueOnce(describedGithub([{
      ref: { service: GITHUB_SERVICE, accountId: 'account-7' },
      status: 'needs_reauth',
      authenticationModeId: 'fine-grained-pat',
      credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
      configurationReady: true,
      configurationRevision: null,
      scopes: [],
    }]));
    authenticateMock
      .mockResolvedValueOnce({ status: 'awaitingManual', attemptId: 'attempt-7' })
      .mockResolvedValueOnce({
        status: 'connected',
        attemptId: 'attempt-7',
        account: { service: GITHUB_SERVICE, accountId: 'account-7' },
      });
    promptSecretInputMock.mockResolvedValueOnce('replacement-secret');
    const output = captureConsoleLogAndMuteStdout();
    try {
      const { handleConnectCommand } = await import('./connect');
      await handleConnectCommand(['github', '--account', 'account-7']);

      expect(authenticateMock).toHaveBeenNthCalledWith(1, {
        operation: 'beginReconnect',
        account: { service: GITHUB_SERVICE, accountId: 'account-7' },
      });
      expect(authenticateMock.mock.calls[0]?.[0]).not.toHaveProperty('modeId');
    } finally {
      output.restore();
    }
  });

  it('prompts fields from the explicitly selected manual mode', async () => {
    const described = describedGithub();
    controlMock.mockResolvedValueOnce({
      ...described,
      descriptor: {
        ...described.descriptor,
        authentication: {
          defaultModeId: 'fine-grained-pat',
          modes: [
            ...described.descriptor.authentication.modes,
            {
              id: 'service-account',
              kind: 'manual',
              outcomeReconciliation: 'none',
              fields: [{
                id: 'credentialsJson',
                title: 'Service-account JSON',
                schema: { type: 'string', minLength: 1 },
                secret: true,
              }],
            },
          ],
        },
      },
    });
    authenticateMock
      .mockResolvedValueOnce({ status: 'awaitingManual', attemptId: 'attempt-mode' })
      .mockResolvedValueOnce({
        status: 'connected',
        attemptId: 'attempt-mode',
        account: { service: GITHUB_SERVICE, accountId: 'account-mode' },
      });
    promptSecretInputMock.mockResolvedValueOnce('{"client_email":"agent@example.com"}');
    const output = captureConsoleLogAndMuteStdout();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { handleConnectCommand } = await import('./connect');
      await handleConnectCommand(['github', '--mode', 'service-account']);

      expect(errors.mock.calls.flat().join(' ')).not.toContain('approval');
      expect(authenticateMock).toHaveBeenNthCalledWith(2, {
        operation: 'submitManual',
        attemptId: 'attempt-mode',
        fields: {
          credentialsJson: '{"client_email":"agent@example.com"}',
        },
      });
    } finally {
      errors.mockRestore();
      output.restore();
    }
  });

  it('continues a pending OAuth provider check through reconciliation rather than device polling', async () => {
    controlMock.mockResolvedValueOnce(describedCodex('providerCheck'));
    authenticateMock
      .mockResolvedValueOnce({
        status: 'awaitingOAuth',
        attemptId: 'attempt-oauth',
        authorizationUrl: 'https://auth.example.test/authorize',
        callbackUrl: 'http://127.0.0.1:1455/callback',
      })
      .mockResolvedValueOnce({
        status: 'outcomeUnknown',
        attemptId: 'attempt-oauth',
        diagnostic: { code: 'provider_response_lost' },
      })
      .mockResolvedValueOnce({
        status: 'pending',
        attemptId: 'attempt-oauth',
        retryAfterMs: 250,
      })
      .mockResolvedValueOnce({
        status: 'connected',
        attemptId: 'attempt-oauth',
        account: { service: CODEX_SERVICE, accountId: 'account-oauth' },
      });
    promptInputMock.mockResolvedValueOnce(
      'http://127.0.0.1:1455/callback?code=oauth-code&state=oauth-state',
    );
    const output = captureConsoleLogAndMuteStdout();
    try {
      const { handleConnectCommand } = await import('./connect');
      await handleConnectCommand(['openai-codex', '--oauth']);

      expect(authenticateMock).toHaveBeenNthCalledWith(3, {
        operation: 'reconcile',
        attemptId: 'attempt-oauth',
      });
      expect(authenticateMock).toHaveBeenNthCalledWith(4, {
        operation: 'reconcile',
        attemptId: 'attempt-oauth',
      });
    } finally {
      output.restore();
    }
  });

  it('continues device authorization through pending results to the connected account', async () => {
    vi.stubEnv('HAPPIER_NO_ANIMATION', '1');
    const described = describedCodex();
    controlMock.mockResolvedValueOnce({
      ...described,
      descriptor: {
        ...described.descriptor,
        authentication: {
          defaultModeId: 'device',
          modes: [{ id: 'device', kind: 'oauthDeviceCode', scopes: ['openid'], outcomeReconciliation: 'none' }],
        },
      },
    });
    authenticateMock
      .mockResolvedValueOnce({
        status: 'awaitingDeviceAuthorization',
        attemptId: 'attempt-device',
        userCode: 'ABCD-1234',
        verificationUri: 'https://auth.example.test/device',
        pollIntervalMs: 250,
      })
      .mockResolvedValueOnce({ status: 'pending', attemptId: 'attempt-device', retryAfterMs: 250 })
      .mockResolvedValueOnce({
        status: 'connected',
        attemptId: 'attempt-device',
        account: { service: CODEX_SERVICE, accountId: 'account-device' },
      });
    const output = captureConsoleLogAndMuteStdout();
    try {
      const { handleConnectCommand } = await import('./connect');
      await handleConnectCommand(['openai-codex', '--device', '--no-open']);

      const rendered = output.logs.join('\n').replace(/\u001b\[[0-9;]*m/gu, '');
      expect(rendered).toContain('ABCD-1234');
      expect(rendered).toContain('Codex: connected');
      expect(rendered).not.toContain('account-device');
      expect(authenticateMock).toHaveBeenNthCalledWith(3, {
        operation: 'pollDevice',
        attemptId: 'attempt-device',
      });
      expect(authenticateMock).not.toHaveBeenCalledWith(expect.objectContaining({ operation: 'cancel' }));
    } finally {
      output.restore();
      vi.unstubAllEnvs();
    }
  });

  it('reads status from daemon-described qualified accounts', async () => {
    controlMock
      .mockResolvedValueOnce(describedGithub([{
        ref: { service: GITHUB_SERVICE, accountId: 'account-1' },
        status: 'connected',
        authenticationModeId: 'fine-grained-pat',
        credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        configurationReady: true,
        configurationRevision: null,
        scopes: [],
        providerIdentity: { email: 'dev@example.com' },
      }]))
      .mockResolvedValueOnce(describedCodex());
    const output = captureConsoleLogAndMuteStdout();
    try {
      const { handleConnectCommand } = await import('./connect');
      await handleConnectCommand(['status']);

      const rendered = output.logs.join('\n');
      expect(rendered).toContain('GitHub account: connected');
      expect(rendered).toContain('dev@example.com');
      expect(rendered).toContain('Codex: not connected');
    } finally {
      output.restore();
    }
  });

  const unnamedAccount = (accountId: string, status: 'connected' | 'needs_reauth' = 'connected') => ({
    ref: { service: CODEX_SERVICE, accountId }, status, authenticationModeId: 'oauth',
    credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationReady: true, configurationRevision: null, scopes: [],
    providerIdentity: { accountId: `provider-${accountId}` },
  });
  let renameAccountForClient: ((account: unknown, name: string) => Promise<void>) | undefined;
  const labelledClient = (labels: Record<string, string> | null) => {
    const readAccountLabels = vi.fn(async () => labels);
    createClientMock.mockReturnValueOnce({
      authenticate: authenticateMock, control: controlMock, readAccountLabels, renameAccount: renameAccountForClient,
      listAccounts: vi.fn(async () => [unnamedAccount('acct_a'), unnamedAccount('acct_labelled'),
        unnamedAccount('acct_signed_out', 'needs_reauth'), unnamedAccount('acct_d')]),
      readContributions: async () => (await import('@/plugins/projection/registry/createResolvedContributionRegistry'))
        .resolveMergedContributionRegistry({}),
      dispose: async () => undefined,
    } as never);
    return readAccountLabels;
  };
  const labels = { 'happier.agent.codex%2Fopenai-codex/acct_labelled': 'Work' };

  it('names accounts in status as the App does, or without a number when the own names cannot be read', async () => {
    const output = captureConsoleLogAndMuteStdout();
    try {
      const { handleConnectCommand } = await import('./connect');
      const readAccountLabels = labelledClient(labels);
      await handleConnectCommand(['status']);
      expect(output.logs.join('\n')).toContain('(Codex account, Work, Codex account 3)');
      expect(readAccountLabels).toHaveBeenCalledTimes(1);
      output.logs.length = 0;
      labelledClient(null);
      await handleConnectCommand(['status']);
      expect(output.logs.join('\n')).toContain('(Codex account, Codex account, Codex account)');
      expect(output.logs.join('\n')).not.toContain('acct_');
    } finally {
      output.restore();
    }
  });

  it('names the account it just connected', async () => {
    const readAccountLabels = labelledClient(labels);
    controlMock.mockResolvedValueOnce(describedCodex());
    authenticateMock.mockResolvedValueOnce({ status: 'connected', attemptId: 'attempt-9',
      account: { service: CODEX_SERVICE, accountId: 'acct_d' } });
    const output = captureConsoleLogAndMuteStdout();
    try {
      const { handleConnectCommand } = await import('./connect');
      await handleConnectCommand(['openai-codex']);
      expect(output.logs.join('\n')).toContain('Codex: connected (Codex account 3)');
      expect(readAccountLabels).toHaveBeenCalledTimes(1);
    } finally {
      output.restore();
    }
  });

  it('reconnects the account a person names as the command shows it, and refuses a name several accounts share', async () => {
    const output = captureConsoleLogAndMuteStdout();
    const accounts = [unnamedAccount('acct_a'), unnamedAccount('acct_labelled'), unnamedAccount('acct_signed_out', 'needs_reauth'),
      { ...unnamedAccount('acct_mail'), providerIdentity: { accountId: 'provider-mail', email: 'Sam@example.test' } },
      { ...unnamedAccount('acct_mail_2'), providerIdentity: { accountId: 'provider-mail-2', email: 'sam@example.test' } }];
    const connect = async (account: string, names: Record<string, string> | null = labels) => {
      const readAccountLabels = labelledClient(names);
      controlMock.mockResolvedValueOnce({ ...describedCodex(), accounts });
      authenticateMock.mockReset();
      authenticateMock.mockResolvedValueOnce({ status: 'connected', attemptId: 'attempt-9',
        account: { service: CODEX_SERVICE, accountId: 'acct_labelled' } });
      const { handleConnectCommand } = await import('./connect');
      const failure = await handleConnectCommand(['openai-codex', '--account', account]).then(() => null, (error: unknown) => String(error));
      expect(readAccountLabels.mock.calls.length).toBeLessThanOrEqual(1);
      return failure ?? authenticateMock.mock.calls[0]?.[0];
    };
    const reconnect = (accountId: string) => ({ operation: 'beginReconnect', account: { service: CODEX_SERVICE, accountId } });
    try {
      expect(await connect('wORK')).toEqual(reconnect('acct_labelled'));
      expect(await connect('Codex account 2')).toEqual(reconnect('acct_signed_out'));
      expect(await connect('acct_mail_2')).toEqual(reconnect('acct_mail_2'));
      const shared = await connect('sam@example.test');
      expect(shared).toContain('acct_mail)');
      expect(shared).toContain('acct_mail_2)');
      expect(shared).not.toContain('acct_a)');
      // Without the own names nobody knows which account has that number.
      expect(await connect('Codex account 2', null)).toContain('acct_signed_out)');
      expect(authenticateMock).not.toHaveBeenCalled();
      expect(await connect('Codex account 9')).toContain('acct_a)');
      expect(authenticateMock).not.toHaveBeenCalled();
    } finally {
      output.restore();
    }
  });

  it('signs in to a new account under a --profile name nothing has yet, and to the named one otherwise', async () => {
    const output = captureConsoleLogAndMuteStdout();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const renameAccount = vi.fn(async (_account: unknown, _name: string) => undefined);
    const connect = async (names: Record<string, string> | null, ...flags: string[]) => {
      labelledClient(names);
      controlMock.mockReset();
      controlMock.mockResolvedValueOnce({ ...describedCodex(), accounts: [unnamedAccount('acct_a'), unnamedAccount('acct_labelled')] });
      authenticateMock.mockReset();
      authenticateMock.mockResolvedValueOnce({ status: 'connected', attemptId: 'attempt-9',
        account: { service: CODEX_SERVICE, accountId: 'acct_d' } });
      renameAccount.mockClear();
      const { handleConnectCommand } = await import('./connect');
      const failure = await handleConnectCommand(['openai-codex', ...flags]).then(() => null, (error: unknown) => String(error));
      return failure ?? authenticateMock.mock.calls[0]?.[0].operation;
    };
    renameAccountForClient = renameAccount;
    try {
      expect(await connect(labels, '--profile', 'Travel')).toBe('beginConnect');
      expect(renameAccount.mock.calls).toEqual([[{ service: CODEX_SERVICE, accountId: 'acct_d' }, 'Travel']]);
      expect(output.logs.join('\n')).toContain('Travel');

      expect(await connect(labels, '--profile', 'work')).toBe('beginReconnect');
      expect(await connect(labels, '--profile', 'acct_a')).toBe('beginReconnect');
      expect(renameAccount).not.toHaveBeenCalled();

      expect(await connect(labels, '--account', 'Travel')).toContain('No Codex account is called');
      // The name may exist: adding a second account under it would be a guess.
      expect(await connect(null, '--profile', 'Travel')).toContain('could not be read');
      expect(authenticateMock).not.toHaveBeenCalled();

      // The sign-in stands when only the name could not be saved.
      renameAccount.mockRejectedValueOnce(new Error('no'));
      expect(await connect(labels, '--profile', 'Travel')).toBe('beginConnect');
    } finally {
      renameAccountForClient = undefined;
      errors.mockRestore();
      output.restore();
    }
  });

  it('reads status in a single bulk listAccounts call when supported instead of N per-service describeService calls', async () => {
    const listAccountsMock = vi.fn(async () => [{
      ref: { service: GITHUB_SERVICE, accountId: 'account-1' },
      status: 'connected' as const,
      authenticationModeId: 'fine-grained-pat',
      credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
      configurationReady: true,
      configurationRevision: null,
      scopes: [],
      providerIdentity: { email: 'dev@example.com' },
    }]);
    createClientMock.mockReturnValueOnce({
      authenticate: authenticateMock,
      control: controlMock,
      listAccounts: listAccountsMock,
      readContributions: async () => (await import('@/plugins/projection/registry/createResolvedContributionRegistry'))
        .resolveMergedContributionRegistry({}),
      dispose: async () => undefined,
    } as never);
    const output = captureConsoleLogAndMuteStdout();
    try {
      const { handleConnectCommand } = await import('./connect');
      await handleConnectCommand(['status']);

      expect(listAccountsMock).toHaveBeenCalledTimes(1);
      expect(listAccountsMock).toHaveBeenCalledWith(expect.arrayContaining([GITHUB_SERVICE, CODEX_SERVICE]));
      expect(controlMock).toHaveBeenCalledTimes(0);
      const rendered = output.logs.join('\n');
      expect(rendered).toContain('GitHub account: connected');
      expect(rendered).toContain('dev@example.com');
      expect(rendered).toContain('Codex: not connected');
    } finally {
      output.restore();
    }
  });
});
