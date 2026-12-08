import { describe, expect, it } from 'vitest';
import type { BuiltInLegacyConnectedAccountOperation } from './generatedBuiltInLegacyConnectedAccountCompatibility.js';

import {
  CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD,
  CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD,
  ConnectedAccountAttemptResponseSchema,
  ConnectedAccountAuthenticationCommandRequestSchema,
  ConnectedAccountControlCommandRequestSchema,
  ConnectedAccountDaemonControlResponseSchema,
} from './connectedAccountDaemonRpcV1.js';

describe('Connected Account daemon RPC v1', () => {
  it('preserves a safe provider diagnostic when an uncertain attempt requires reconnecting', () => {
    const response = { status: 'reconnectRequired', attemptId: 'attempt-1',
      code: 'connected_account_authentication_outcome_unknown',
      diagnostic: { code: 'claude_subscription_oauth_outcome_unknown', severity: 'error',
        message: 'Claude did not return a conclusive OAuth result.' } };
    expect(ConnectedAccountAttemptResponseSchema.parse(response)).toEqual(response);
    const { diagnostic: _diagnostic, ...withoutDiagnostic } = response;
    expect(ConnectedAccountAttemptResponseSchema.parse(withoutDiagnostic)).toEqual(withoutDiagnostic);
  });
  it.each(['https://issuer.example', `https://issuer.example/${'issuer-path'.repeat(420)}`])('carries the returned issuer to the daemon completion owner (%#)', (iss) => {
    const request = { v: 1, machineId: 'machine-1', command: { operation: 'completeOAuth', attemptId: 'attempt',
      completion: { code: 'code', callbackUrl: 'https://cloud.happier.dev/oauth/mcp/callback', state: 'attempt.random', iss } } };
    expect(ConnectedAccountAuthenticationCommandRequestSchema.parse(request)).toEqual(request);
  });
  it('accepts a denial with full state over the completion RPC and rejects a mixed response', () => {
    const completion = { callbackUrl: 'https://cloud.happier.dev/oauth/connected-account/callback', state: 'attempt.random',
      denial: { error: 'invalid_scope', errorDescription: 'Check the scopes.', errorUri: 'https://issuer.example/help' } };
    const request = { v: 1, machineId: 'machine-1', command: { operation: 'completeOAuth', attemptId: 'attempt', completion } };
    expect(ConnectedAccountAuthenticationCommandRequestSchema.parse(request)).toEqual(request);
    expect(ConnectedAccountAuthenticationCommandRequestSchema.safeParse({ ...request, command: { ...request.command,
      completion: { ...completion, code: 'ambiguous' } } }).success).toBe(false);
  });
  it('carries exact reviewed native responsibility through the existing revoke command and response', () => {
    const account = { service: { pluginId: 'acme.accounts', localId: 'work' }, accountId: 'account-1' };
    const recovery = { reference: 'native-resource', reason: 'manual_recovery' };
    const disposition = { managedId: 'retained-machine', expectedIntentRevision: 1, expectedAllocation: 'may-exist',
      expectedRecovery: recovery, responsibility: 'manual' };
    const command = { operation: 'revokeAccount', account, cleanupGroupReferences: false, managedResourceDispositions: [disposition] };
    expect(ConnectedAccountControlCommandRequestSchema.parse({ v: 1, machineId: 'machine-1', command })).toMatchObject({ command });
    const resources = [{ managedId: 'retained-machine', homeId: 'home-1', custodianAccountId: 'owner-1', intentRevision: 1,
      controller: { machineId: 'controller-1', installationId: 'installation-1' }, provider: { pluginId: 'acme.compute', localId: 'cloud' },
      allocation: 'may-exist', recovery }];
    expect(ConnectedAccountDaemonControlResponseSchema.parse({ status: 'removalReviewRequired', account, resources }))
      .toMatchObject({ status: 'removalReviewRequired', account, resources });
  });

  it('distinguishes emergency local revocation from a claimed provider revoke', () => {
    const account = { service: { pluginId: 'acme.accounts', localId: 'work' }, accountId: 'account-1' };
    expect(ConnectedAccountControlCommandRequestSchema.parse({ v: 1, machineId: 'machine-1', command: {
      operation: 'revokeAccount', account, cleanupGroupReferences: false, emergencyRevoke: true,
    } })).toMatchObject({ command: { emergencyRevoke: true } });
    expect(ConnectedAccountDaemonControlResponseSchema.parse({ status: 'revoked', account, remoteStatus: 'remoteNotAttempted' }))
      .toMatchObject({ status: 'revoked', remoteStatus: 'remoteNotAttempted' });
  });

  it('carries upstream-only Account-erasure revocation without claiming Home deletion', () => {
    const account = { service: { pluginId: 'acme.accounts', localId: 'work' }, accountId: 'account-1' };
    const command = { operation: 'revokeAccount' as const, account, cleanupGroupReferences: false,
      remoteOnlyForErasure: true };
    expect(ConnectedAccountControlCommandRequestSchema.parse({ v: 1, machineId: 'machine-1', command }))
      .toMatchObject({ command });
    expect(ConnectedAccountDaemonControlResponseSchema.parse({ status: 'remoteOnly', account,
      remoteStatus: 'remoteRevoked' })).toMatchObject({ status: 'remoteOnly', account });
  });

  it('owns the exact stable method names', () => {
    expect(CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD)
      .toBe('daemon.connectedAccounts.authentication.command');
    expect(CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD)
      .toBe('daemon.connectedAccounts.control.command');
  });

  it('rejects response values outside the one bounded producer contract', () => {
    expect(ConnectedAccountAttemptResponseSchema.safeParse({
      status: 'awaitingOAuth',
      attemptId: 'attempt-1',
      authorizationUrl: 'not-a-url',
      callbackUrl: 'http://127.0.0.1/callback',
    }).success).toBe(false);
    expect(ConnectedAccountAttemptResponseSchema.safeParse({
      status: 'awaitingDeviceAuthorization',
      attemptId: 'attempt-1',
      verificationUri: `https://example.com/${'x'.repeat(8_192)}`,
      pollIntervalMs: 0,
    }).success).toBe(false);
    expect(ConnectedAccountAttemptResponseSchema.safeParse({
      status: 'pending',
      attemptId: 'attempt-1',
      retryAfterMs: 1.5,
    }).success).toBe(false);
  });

  it('keeps reconnect configuration CAS and strict response envelopes', () => {
    expect(ConnectedAccountAuthenticationCommandRequestSchema.parse({
      v: 1,
      machineId: 'machine-1',
      command: {
        operation: 'beginReconnect',
        account: {
          service: {
            pluginId: 'acme.accounts',
            localId: 'work',
          },
          accountId: 'account-1',
        },
        expectedConfigurationRevision: 'configuration-1',
      },
    })).toMatchObject({
      command: {
        operation: 'beginReconnect',
        expectedConfigurationRevision: 'configuration-1',
      },
    });
    expect(ConnectedAccountDaemonControlResponseSchema.safeParse({
      status: 'outcomeUnknown',
      account: {
        service: {
          pluginId: 'acme.accounts',
          localId: 'work',
        },
        accountId: 'account-1',
      },
      extra: true,
    }).success).toBe(false);
  });

  it('admits bounded rate-limit evidence on terminal provider failures only', () => {
    expect(ConnectedAccountAttemptResponseSchema.safeParse({
      status: 'unavailable',
      attemptId: 'attempt-1',
      code: 'sentry_rate_limited',
      failureClass: 'rateLimit',
      retryNotBeforeMs: 1_786_000_060_000,
    }).success).toBe(true);
    expect(ConnectedAccountAttemptResponseSchema.safeParse({
      status: 'unavailable',
      code: 'sentry_rate_limited',
      failureClass: 'transient',
      retryNotBeforeMs: 1_786_000_060_000,
    }).success).toBe(false);
    expect(ConnectedAccountAttemptResponseSchema.safeParse({
      status: 'unavailable',
      code: 'sentry_rate_limited',
      failureClass: 'rateLimit',
      retryNotBeforeMs: -1,
    }).success).toBe(false);
    expect(ConnectedAccountAttemptResponseSchema.safeParse({
      status: 'unavailable',
      code: 'sentry_rate_limited',
      retryNotBeforeMs: 1_786_000_060_000,
    }).success).toBe(false);
    expect(ConnectedAccountAttemptResponseSchema.safeParse({
      status: 'unavailable',
      code: 'sentry_rate_limited',
      failureClass: 'rateLimit',
      retryNotBeforeMs: Number.MAX_SAFE_INTEGER + 1,
    }).success).toBe(false);
  });

  it('carries daemon-proven account-list transport only when the caller requests admission', () => {
    const admitted = ConnectedAccountControlCommandRequestSchema.parse({
      v: 1,
      machineId: 'machine-1',
      command: {
        operation: 'describeService',
        service: {
          pluginId: 'happier.agent.codex',
          localId: 'openai-codex',
        },
        requiredOperation: 'account_list',
      },
    });
    if (admitted.command.operation !== 'describeService') throw new Error('Expected describeService command');
    const operation: BuiltInLegacyConnectedAccountOperation | undefined = admitted.command.requiredOperation;
    expect(operation).toBe('account_list');
    expect(admitted).toMatchObject({
      command: {
        operation: 'describeService',
        requiredOperation: 'account_list',
      },
    });
    expect(ConnectedAccountDaemonControlResponseSchema.parse({
      status: 'described',
      service: {
        pluginId: 'happier.agent.codex',
        localId: 'openai-codex',
      },
      descriptor: {
        id: 'openai-codex',
        title: 'Codex',
        authentication: {
          defaultModeId: 'oauth',
          modes: [{
            id: 'oauth',
            kind: 'oauthAuthorizationCode',
            callbackUrl: 'https://provider.example/oauth/callback',
            pkce: 'required',
            outcomeReconciliation: 'none',
          }],
        },
      },
      occurrenceId: 'occurrence-1',
      sourceCustody: {
        kind: 'bundled_first_party',
        packagedRuntime: { kind: 'cli_version_root', versionRootId: 'cli-1.2.3' },
      },
      accounts: [],
      operationTransport: {
        kind: 'legacy',
        peerClass: 'exact_v0_2_1',
        serviceId: 'openai-codex',
      },
    })).toMatchObject({
      status: 'described',
      operationTransport: {
        peerClass: 'exact_v0_2_1',
      },
    });
    // The daemon relays whatever the Account holds for the service, including
    // rows preserved past the capacity a current writer would admit. Rejecting
    // them here would take the whole describe response, not one row, offline.
    expect(ConnectedAccountDaemonControlResponseSchema.safeParse({
      status: 'described',
      service: {
        pluginId: 'happier.agent.codex',
        localId: 'openai-codex',
      },
      descriptor: {
        id: 'openai-codex',
        title: 'Codex',
        authentication: {
          defaultModeId: 'oauth',
          modes: [{
            id: 'oauth',
            kind: 'oauthAuthorizationCode',
            callbackUrl: 'https://provider.example/oauth/callback',
            pkce: 'required',
            outcomeReconciliation: 'none',
          }],
        },
      },
      occurrenceId: 'occurrence-1',
      sourceCustody: {
        kind: 'bundled_first_party',
        packagedRuntime: { kind: 'cli_version_root', versionRootId: 'cli-1.2.3' },
      },
      accounts: Array.from({ length: 501 }, (_unused, index) => ({
        ref: {
          service: {
            pluginId: 'happier.agent.codex',
            localId: 'openai-codex',
          },
          accountId: `retained/${index}`,
        },
        status: 'connected',
        authenticationModeId: 'oauth',
        revisionSemantics: 'revisioned',
        credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz',
        configurationReady: false,
        configurationRevision: null,
        kind: 'oauth',
        expiresAt: null,
        lastUsedAt: null,
      })),
    }).success).toBe(true);
    expect(ConnectedAccountControlCommandRequestSchema.parse({
      v: 1,
      machineId: 'machine-1',
      command: {
        operation: 'describeService',
        service: {
          pluginId: 'happier.agent.codex',
          localId: 'openai-codex',
        },
        requiredOperation: 'quota_refresh',
      },
    })).toMatchObject({
      command: { requiredOperation: 'quota_refresh' },
    });
  });
});
