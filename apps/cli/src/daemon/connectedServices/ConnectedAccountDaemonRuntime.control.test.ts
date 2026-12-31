import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import axios from 'axios';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  accountSettingsParse,
  FeaturesResponseSchema,
  QualifiedConnectedAccountCredentialSnapshotV4Schema,
  QualifiedConnectedAccountCredentialMutationV4Schema,
  QualifiedConnectedAccountCredentialHealthPatchV4Schema,
  assertConnectedAccountOperationTransportV1,
  sealSavedSecretResourceStoredContentV1,
  PluginConnectedAccountDescriptorContributionV2Schema,
} from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD, ConnectedAccountRevokeResponseV1Schema } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { createManualTokenConnectedAccount } from '@happier-dev/plugin-sdk/connected-accounts';
import { readSignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { RpcError } from '@happier-dev/protocol/rpcErrors';

import { registerMachineConnectedAccountRpcHandlers } from '@/api/machine/rpcHandlers.connectedAccounts';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { createCliMachineActionTransport } from '@/session/actions/cliActionDeps/machineTransport';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { PluginError, type PluginContributionRef } from '@happier-dev/plugin-sdk';
import { createSecretSourceHostFixture } from '@/plugins/testkit/secretSources';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import {
  createAccountSettingsConnectedAccountSecrets,
  createQualifiedConnectedAccountDaemonPersistence,
} from './qualifiedConnectedAccountDaemonPersistence';
import { resolveQualifiedConnectedAccountPeerOperationTransport } from '@/api/client/qualifiedConnectedAccountApi';
import { createConnectedAccountAttemptTransactionApiBoundary } from '@/testkit/connectedAccountAttemptTransactionApi';
import { createQualifiedConnectedAccountAttemptTransactionAdapters } from './qualifiedConnectedAccountAttemptTransactionAdapters';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { scheduleRevokedConnectedAccountHomeCleanup } from '../startDaemon';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { ConnectedServiceGroupHomeCleanupScheduler } from './homes/ConnectedServiceGroupHomeCleanupScheduler';
import { resolveConnectedServiceAccountHomesDir } from './homes/resolveConnectedServiceHomeDir';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { createPluginReloadController, type PluginReloadController } from '@/plugins/runtime/reload/controller';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { logger } from '@/ui/logger';
import { createConnectedAccountHostRuntimeInvoker } from '@/plugins/runtime/connectedAccounts/runtimeInvoker';
import type { ConnectedAccountOAuthCallbackCompletion } from '@happier-dev/cli-common/connectedAccounts';
import { createPluginInvocationServiceBinding } from '@/plugins/runtime/invocation/services/factory';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import {
  createConnectedAccountContributionRegistry,
  type ConnectedAccountRuntimeRegistration,
} from '@/plugins/runtime/connectedAccounts/contributionRegistry';
import type {
  ConnectedAccountConfigurationRecord,
  ConnectedAccountConfigurationTarget,
} from '@happier-dev/cli-common/connectedAccounts';
import type {
  ResolvedConnectedAccountDescriptorContribution,
} from '@/plugins/projection/registry/types';
import type {
  QualifiedConnectedAccountEstablishedRuntimeOwner,
} from './qualifiedConnectedAccountEstablishedRuntimeOwner';

import {
  createConnectedAccountDaemonRuntime,
  type ConnectedAccountDaemonPersistence,
} from './ConnectedAccountDaemonRuntime';

type ConfigurationConsequenceApply = Parameters<
  typeof createConnectedAccountDaemonRuntime
>[0]['configurationConsequences']['apply'];

const service = Object.freeze({ pluginId: 'acme.accounts', localId: 'work' });
const account = Object.freeze({ service, accountId: 'account-1' });
const qualifiedAccountFeatures = {
  status: 'ready' as const,
  features: FeaturesResponseSchema.parse({
    features: {},
    capabilities: { connectedServices: { qualifiedAccounts: { protocolVersion: 4 } } },
  }),
};

function createAttemptAddresses(now?: () => number) {
  const credentials = { token: 'fixture', encryption: null };
  return createQualifiedConnectedAccountAttemptTransactionAdapters({
    credentials, getAccountEncryptionMode: async () => 'plain',
    requestCurrentness: createAccountEncryptionCurrentnessRequestFixture(credentials),
    api: createConnectedAccountAttemptTransactionApiBoundary(), ...(now ? { now } : {}),
  }).address;
}
const runtimeIdentity = Object.freeze({
  occurrenceId: createPluginRuntimeOccurrenceId(service.pluginId),
  sourceCustody: Object.freeze({
    kind: 'managed' as const,
    immutableGenerationId: 'artifact-1',
    installSource: 'archive' as const,
  }),
});
const descriptor = PluginConnectedAccountDescriptorContributionV2Schema.parse({
  id: service.localId,
  title: 'Acme Work',
  authentication: {
    defaultModeId: 'oauth',
    modes: [{
      id: 'oauth',
      kind: 'oauthAuthorizationCode',
      callbackUrl: 'https://provider.example/oauth/callback',
      pkce: 'required',
      outcomeReconciliation: 'none',
      configuration: {
        scope: 'service',
        changeBehavior: 'refresh',
        fields: [{
          id: 'endpoint',
          title: 'Endpoint',
          schema: { type: 'string', minLength: 1 },
          semantic: 'connectedAccountOrigin',
          required: true,
        }, {
          id: 'clientSecret',
          title: 'Client secret',
          schema: { type: 'string', minLength: 1 },
          required: true,
          secret: true,
        }],
      },
    }, {
      id: 'account-oauth',
      kind: 'oauthDeviceCode',
      outcomeReconciliation: 'none',
      configuration: {
        scope: 'account',
        changeBehavior: 'reconnect',
        fields: [{
          id: 'tenant',
          title: 'Tenant',
          schema: { type: 'string', minLength: 1 },
          required: true,
        }],
      },
    }],
  },
});

describe('ConnectedAccountDaemonRuntime control facade', () => {
  it.each(['manual', 'oauth', 'device', 'cancelledManual', 'selectedSecret', 'unavailableSecret', 'cancelledOAuthCreate', 'invalidMode', 'configurationFailure', 'disposedDuringAdmission'] as const)('retains the admitted %s callback and state through successor publication, then releases it at cleanup', async (scenario) => {
    const authentication = scenario === 'oauth' || scenario === 'cancelledOAuthCreate' ? 'oauth' : scenario === 'device' ? 'device' : 'manual';
    let now = 1_000;
    let oldDisposed = false;
    let callbackEntered = false;
    let releaseCallback!: () => void;
    const callbackGate = new Promise<void>((resolve) => { releaseCallback = resolve; });
    let configurationReadEntered = false;
    let releaseConfiguration!: () => void;
    const configurationGate = new Promise<void>((resolve) => { releaseConfiguration = resolve; });
    let transactionCreateEntered = false;
    let transactionClosed = false;
    const usesSelectedSecret = scenario === 'selectedSecret' || scenario === 'unavailableSecret';
    const resourceId = 'selected-key';
    const selectedSecret = `happier:shared-secret:v1:${resourceId}`;
    let acquisitions = 0;
    const acquire = vi.fn(async () => scenario === 'unavailableSecret' || ++acquisitions > 1
      ? { ok: false as const, code: 'authentication_required' as const, repair: 'unlock' as const }
      : { ok: true as const, value: 'original-secret' });
    let selectedSecretReader: ConnectedAccountDaemonPersistence['configuration']['secrets'] | undefined;
    if (usesSelectedSecret) {
      const fixture = await createSecretSourceHostFixture({ runtime: { acquire } });
      onTestFinished(() => fixture.dispose());
      const actor = 'requester';
      const token = `e30.${Buffer.from(JSON.stringify({ sub: actor })).toString('base64url')}.signature`;
      const expectedScopeKey = resolveAccountSettingsScopeKeyForToken(token);
      const operationContext = createInvocationSavedSecretOperationContextV1({
        credentials: { token, encryption: null }, serverHttpBaseUrl: 'http://127.0.0.1:1',
        isCurrent: async () => true, secretSources: fixture.host,
        snapshot: { scopeKey: expectedScopeKey, source: 'network', settings: accountSettingsParse({}),
          settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [] },
      });
      const home = vi.spyOn(axios, 'get').mockImplementation(async url => {
        expect(new URL(String(url)).pathname).toBe(SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1);
        return { status: 200, data: { resources: [{
          resourceId, encryptionMode: 'plain', recipientEnvelope: null,
          entry: { ref: selectedSecret, source: 'shared_resource', relationship: 'owner',
            name: 'Selected token', kind: 'token', ownerAccountId: actor, revision: 1, materialStatus: 'ready',
            capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
          storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
            content: { v: 2, name: 'Selected token', kind: 'token', source: { kind: 'external',
              contribution: fixture.contribution, account: 'stand-in', reference: 'op://vault/item/token' } } }),
        }] } };
      });
      onTestFinished(() => { home.mockRestore(); operationContext.withdrawCatalog(); });
      selectedSecretReader = createAccountSettingsConnectedAccountSecrets({ expectedScopeKey, operationContext });
    }
    const createRegistry = (successor: boolean) => {
      const identity = { ...runtimeIdentity, occurrenceId: createPluginRuntimeOccurrenceId(service.pluginId) };
      let current = true;
      const authenticationMode = authentication === 'manual'
        ? { id: authentication, kind: 'manual', outcomeReconciliation: 'none',
          ...(usesSelectedSecret && !successor ? { credentialFieldKeys: { token: 'token' } } : {}), fields: [{ id: successor ? 'apiKey' : 'token', title: 'Secret', schema: { type: 'string' }, secret: true }] }
        : { id: authentication, kind: authentication === 'oauth' ? 'oauthAuthorizationCode' : 'oauthDeviceCode', outcomeReconciliation: 'none', ...(authentication === 'oauth' ? { pkce: 'required', callbackUrl: 'http://127.0.0.1/callback' } : {}) };
      const definition = PluginConnectedAccountDescriptorContributionV2Schema.parse({ id: service.localId, title: 'Work', authentication: { defaultModeId: authentication, modes: [{ ...authenticationMode,
        ...(['configurationFailure', 'disposedDuringAdmission'].includes(scenario) ? { configuration: { scope: 'service', changeBehavior: 'refresh', fields: [{ id: 'endpoint', title: 'Endpoint', schema: { type: 'string' }, required: true }] } } : {}),
      }] } });
      const complete: Extract<Extract<ConnectedAccountRuntimeRegistration, { realm?: 'daemon' }>['runtime']['authentication']['modes'][string], { kind: 'manual' }>['complete'] = async (input, context) => {
        if (scenario === 'selectedSecret') expect(input.fields).toEqual({ token: 'original-secret' });
        if (successor) return { status: 'rejected', diagnostic: { code: 'successor_entered', severity: 'error' } };
        if (scenario === 'cancelledManual') {
          callbackEntered = true;
          await callbackGate;
        }
        if (authentication !== 'manual') expect(await context.attemptCredentials.get('challenge')).toBe('original-challenge');
        return { status: 'connected', displayName: 'Original account', scopes: [] };
      };
      const modes: Extract<ConnectedAccountRuntimeRegistration, { realm?: 'daemon' }>['runtime']['authentication']['modes'] = authentication === 'manual'
        ? { manual: { kind: 'manual', complete } }
        : authentication === 'oauth'
          ? { oauth: { kind: 'oauthAuthorizationCode', begin: async (_input, context) => {
            await context.attemptCredentials.set('challenge', 'original-challenge');
            if (scenario === 'oauth') await callbackGate;
            return { status: 'awaitingOAuthRedirect', authorizationUrl: 'https://provider.example/authorize', expiresAtMs: 61_000 };
          }, complete: async (_input, context) => complete({ fields: {} }, context), cancel: async () => {} } }
          : { device: { kind: 'oauthDeviceCode', begin: async (context) => {
            await context.attemptCredentials.set('challenge', 'original-challenge');
            return { status: 'awaitingDeviceAuthorization', verificationUri: 'https://provider.example/device', userCode: 'ABCD', expiresAtMs: 61_000, pollIntervalMs: 5_000 };
          }, poll: async (context) => complete({ fields: {} }, context), cancel: async () => {} } };
      const registeredRuntime: Extract<ConnectedAccountRuntimeRegistration, { realm?: 'daemon' }>['runtime'] = {
        authentication: { modes }, refresh: async () => ({ status: 'connected' }), revoke: async () => ({ status: 'remoteUnsupported' }),
        status: async () => ({ status: 'connected' }), materialize: async () => ({ kind: 'environment', env: {} }),
      };
      const contributions = createConnectedAccountContributionRegistry({
        descriptors: [{ provenance: 'external', source: { kind: 'path' }, pluginId: service.pluginId, definition }],
        readPluginOccurrenceId: () => identity.occurrenceId, readPluginSourceCustody: () => identity.sourceCustody,
        isPluginOccurrenceCurrent: () => current, activateOnDemand: async () => {},
        readRegistrations: () => [{ pluginId: service.pluginId, localId: service.localId, occurrenceId: identity.occurrenceId, runtime: registeredRuntime }],
      });
      const invoker = createConnectedAccountHostRuntimeInvoker({
        resolveRuntime: contributions.resolve, resolvePlugin: () => ({ version: '1.0.0', hostAccessRequests: [] }),
        resolveHostPolicy: () => ({ hostAccess: [], serviceBinding: createPluginInvocationServiceBinding(identity.occurrenceId, 'producer') }),
        createServices: () => createUnavailablePluginServices(), registerRawForRedaction: () => {},
      });
      // Unrelated registry catalogs are inert fixture data; publication, leases,
      // auth invocation and configuration admission all execute their real owners.
      return {
        contributes: { agents: [], providers: [], actions: [], resources: [], activationTargets: [] },
        pluginDiagnosticsByPluginId: { [service.pluginId]: [] }, activatedPluginIds: new Set<string>(),
        readPluginOccurrenceId: () => identity.occurrenceId, readPluginSourceCustody: () => identity.sourceCustody,
        connectedAccountContributions: contributions, resolveConnectedAccountRuntime: contributions.resolve, connectedAccountRuntimeInvoker: invoker,
        fencePluginConsumers: () => { current = false; }, retirePluginConsumers: async () => { current = false; },
        dispose: async () => { contributions.dispose(); if (!successor) oldDisposed = true; },
      } as unknown as ResolvedExecutablePluginRuntimeRegistry;
    };
    const initial = createRegistry(false);
    const reloadController = createPluginReloadController({ resolveRuntimeRegistry: async () => initial });
    const daemon = createConnectedAccountDaemonRuntime({
      reloadController, now: () => now, createAttemptId: () => 'attempt-custody', createAccountId: () => 'account-custody',
      persistence: {
        profiles: { list: async () => [] },
        configuration: { read: async () => {
          if (scenario === 'configurationFailure') throw new Error('database unavailable');
          if (scenario === 'disposedDuringAdmission') {
            configurationReadEntered = true;
            await configurationGate;
            return { revision: 'config-1', values: { endpoint: 'https://provider.example' }, secretRefs: {} };
          }
          return null;
        }, replace: async () => ({ status: 'conflict' }), destroyAttempt: async () => {}, secrets: selectedSecretReader ?? {
          admit: async () => {}, has: async () => false, read: async () => null,
        } },
        attempts: {
          attemptAddresses: createAttemptAddresses(() => now),
          accounts: { readExact: async () => null },
          oauth: { create: async () => {
            transactionCreateEntered = true;
            if (scenario === 'cancelledOAuthCreate') await callbackGate;
            return { request: { callbackUrl: 'http://127.0.0.1/callback', state: 'oauth-state', pkce: { challenge: 'challenge', method: 'S256' as const } }, acceptCompletion: async <Completion extends ConnectedAccountOAuthCallbackCompletion>(completion: Completion) => ({ ...completion, pkceVerifier: 'verifier' }), close: async () => { transactionClosed = true; } };
          } },
          settlement: { settle: async (request) => ({ status: 'connected', account: { service, accountId: request.accountId } }) },
        },
      },
      configurationConsequences: { assertAvailable: async () => {}, apply: async () => {} }, revocation: {} as never,
    });
    try {
      if (scenario === 'invalidMode' || scenario === 'configurationFailure') {
        const admission = daemon.execute({ operation: 'beginConnect', service, modeId: scenario === 'invalidMode' ? 'absent-mode' : authentication });
        if (scenario === 'configurationFailure') await expect(admission).rejects.toThrow('database unavailable');
        else expect((await admission).status).toBe('unavailable');
        await reloadController.adoptPreparedRuntimeRegistry({ registry: createRegistry(true), changedPluginIds: [service.pluginId], runningSessionDisposition: 'retainRunningSessions' });
        await vi.waitFor(() => expect(oldDisposed).toBe(true));
        expect(callbackEntered).toBe(false);
        return;
      }
      if (scenario === 'disposedDuringAdmission') {
        const admission = daemon.execute({ operation: 'beginConnect', service, modeId: authentication });
        await vi.waitFor(() => expect(configurationReadEntered).toBe(true));
        daemon.dispose();
        releaseConfiguration();
        expect((await admission).status).toBe('unavailable');
        await reloadController.adoptPreparedRuntimeRegistry({ registry: createRegistry(true), changedPluginIds: [service.pluginId], runningSessionDisposition: 'retainRunningSessions' });
        await vi.waitFor(() => expect(oldDisposed).toBe(true));
        expect(callbackEntered).toBe(false);
        return;
      }
      const beginning = daemon.execute({ operation: 'beginConnect', service, modeId: authentication });
      if (scenario === 'cancelledOAuthCreate') {
        await vi.waitFor(() => expect(transactionCreateEntered).toBe(true));
        await expect(daemon.execute({ operation: 'cancel', attemptId: 'attempt-custody' })).resolves.toMatchObject({ status: 'cancelled' });
        releaseCallback();
        expect((await beginning).status).not.toBe('awaitingOAuth');
        await vi.waitFor(() => expect(transactionClosed).toBe(true));
        await vi.waitFor(async () => expect(await daemon.execute({ operation: 'read', attemptId: 'attempt-custody' })).toMatchObject({ status: 'unavailable', code: 'connected_account_attempt_not_found' }));
        await reloadController.adoptPreparedRuntimeRegistry({ registry: createRegistry(true), changedPluginIds: [service.pluginId], runningSessionDisposition: 'retainRunningSessions' });
        await vi.waitFor(() => expect(oldDisposed).toBe(true));
        return;
      }
      if (scenario === 'oauth') {
        await vi.waitFor(async () => expect(await daemon.execute({ operation: 'read', attemptId: 'attempt-custody' })).toMatchObject({ status: 'starting' }));
        const ready = daemon.execute({ operation: 'read', attemptId: 'attempt-custody', waitForProviderStart: true });
        releaseCallback();
        expect(await ready).toMatchObject({ status: 'awaitingOAuth' });
      } else if (authentication !== 'manual') await vi.waitFor(async () => expect(await daemon.execute({ operation: 'read', attemptId: 'attempt-custody' })).toMatchObject({ status: authentication === 'oauth' ? 'awaitingOAuth' : 'awaitingDeviceAuthorization' }));
      const begun = await beginning;
      expect(begun).toMatchObject({ status: authentication === 'manual' ? 'awaitingManual' : authentication === 'oauth' ? 'awaitingOAuth' : 'awaitingDeviceAuthorization', attemptId: 'attempt-custody' });
      if (scenario === 'cancelledManual') {
        const completion = daemon.execute({ operation: 'submitManual', attemptId: 'attempt-custody', fields: { token: 'original-secret' } });
        await vi.waitFor(() => expect(callbackEntered).toBe(true));
        await reloadController.adoptPreparedRuntimeRegistry({ registry: createRegistry(true), changedPluginIds: [service.pluginId], runningSessionDisposition: 'retainRunningSessions' });
        await expect(daemon.execute({ operation: 'cancel', attemptId: 'attempt-custody' })).resolves.toMatchObject({ status: 'cancelled' });
        expect(oldDisposed).toBe(false);
        releaseCallback();
        expect((await completion).status).not.toBe('connected');
        await vi.waitFor(() => expect(oldDisposed).toBe(true));
        await expect(daemon.execute({ operation: 'read', attemptId: 'attempt-custody' })).resolves.toMatchObject({ status: 'unavailable', code: 'connected_account_attempt_not_found' });
        return;
      }
      await reloadController.adoptPreparedRuntimeRegistry({ registry: createRegistry(true), changedPluginIds: [service.pluginId], runningSessionDisposition: 'retainRunningSessions' });
      expect(oldDisposed).toBe(false);
      now = 6_000;
      const result = await daemon.execute(authentication === 'manual'
        ? { operation: 'submitManual', attemptId: 'attempt-custody',
          ...(usesSelectedSecret ? { fields: {}, selectedSecrets: { token: { ref: selectedSecret, resourceRevision: 1 } } }
            : { fields: { token: 'original-secret' } }) }
        : authentication === 'oauth'
          ? { operation: 'completeOAuth', attemptId: 'attempt-custody', completion: { callbackUrl: 'http://127.0.0.1/callback', state: 'oauth-state', code: 'code' } }
          : { operation: 'pollDevice', attemptId: 'attempt-custody' });
      if (scenario === 'unavailableSecret') {
        expect(result).toMatchObject({ status: 'unavailable', code: 'secret_missing' });
        expect(acquire).toHaveBeenCalledOnce();
        return;
      }
      expect(result).toMatchObject({ status: 'connected', account: { service, accountId: 'account-custody' } });
      if (scenario === 'selectedSecret') expect(acquire).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(oldDisposed).toBe(true));
      await expect(daemon.execute({ operation: 'read', attemptId: 'attempt-custody' })).resolves.toEqual(result);
      await expect(daemon.execute({ operation: 'reconcile', attemptId: 'attempt-custody' })).resolves.toEqual(result);
      await expect(daemon.execute({ operation: 'cancel', attemptId: 'attempt-custody' })).resolves.toEqual(result);
      await expect(daemon.execute({ operation: 'read', attemptId: 'attempt-custody' })).resolves.toMatchObject({ status: 'unavailable', code: 'connected_account_attempt_not_found' });
    } finally { releaseCallback(); releaseConfiguration(); daemon.dispose(); await reloadController.shutdown(); }
  });
  it.each(['beginConnect', 'beginReconnect'] as const)(
    'fails %s at persistence admission before acquiring or invoking plugin runtime',
    async (operation) => {
      const unsupported = Object.assign(
        new Error('legacy unfenced mutation unsupported'),
        { code: 'connected_account_legacy_operation_unsupported' },
      );
      const assertAuthenticationActionAllowed = vi.fn(() => {
        throw unsupported;
      });
      const acquireRuntimeRegistry = vi.fn();
      const daemon = createConnectedAccountDaemonRuntime({
        reloadController: {
          acquireRuntimeRegistry,
        } as unknown as PluginReloadController,
        persistence: {
          profiles: { list: vi.fn(async () => []) },
          configuration: {
            read: vi.fn(async () => null),
            replace: vi.fn(),
            destroyAttempt: vi.fn(),
            secrets: {
              admit: vi.fn(async () => undefined),
              has: vi.fn(async () => false),
              read: vi.fn(async () => null),
            },
          },
          attempts: {
            assertAuthenticationActionAllowed,
            accounts: { readExact: vi.fn(async () => null) },
            oauth: { create: vi.fn() },
            settlement: { settle: vi.fn() },
          },
        } as unknown as ConnectedAccountDaemonPersistence,
        configurationConsequences: {
          assertAvailable: vi.fn(),
          apply: vi.fn(),
        },
        revocation: {} as never,
      });

      await expect(daemon.execute(
        operation === 'beginConnect'
          ? {
              operation,
              service,
              modeId: 'oauth',
            }
          : {
              operation,
              account,
            },
      )).rejects.toBe(unsupported);
      expect(assertAuthenticationActionAllowed).toHaveBeenCalledOnce();
      expect(acquireRuntimeRegistry).not.toHaveBeenCalled();
    },
  );

  it('revalidates mutable peer admission before an active reconnect invokes its plugin', async () => {
    const logInfo = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const manualDescriptor =
      PluginConnectedAccountDescriptorContributionV2Schema.parse({
        id: service.localId,
        title: 'Acme Work',
        authentication: {
          defaultModeId: 'manual',
          modes: [{
            id: 'manual',
            kind: 'manual',
            outcomeReconciliation: 'none',
            fields: [{
              id: 'token',
              title: 'Token',
              schema: { type: 'string' },
              secret: true,
            }],
          }],
        },
      });
    let snapshot: typeof qualifiedAccountFeatures | undefined = qualifiedAccountFeatures;
    const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const nextRevision = 'csr_aaaaaaaaaaaaaaaaaaaaaa';
    let grant = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
      ref: account,
      authenticationModeId: 'manual',
      revisionSemantics: 'revisioned',
      credentialRevision,
      configurationRevision: null,
      content: { t: 'plain', v: { v: 1, values: { token: 'existing-token' } } },
      metadata: { scopes: [] },
    });
    const getCredential = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const requested = new URL(String(url));
      expect(requested.pathname).toBe('/v4/connect/qualified/credential');
      expect(JSON.parse(requested.searchParams.get('ref') ?? 'null')).toEqual(account);
      return { status: 200, data: grant };
    });
    const replaceCredential = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(new URL(String(url)).pathname).toBe('/v4/connect/qualified/credential');
      const mutation = QualifiedConnectedAccountCredentialMutationV4Schema.parse(body);
      expect(mutation.ref).toEqual(account);
      expect(mutation.expectedCredentialRevision).toBe(grant.credentialRevision);
      grant = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ...grant, credentialRevision: nextRevision, content: mutation.content, metadata: mutation.metadata,
      });
      return { status: 200, data: { success: true, credentialRevision: nextRevision, configurationRevision: null } };
    });
    const updateCredentialHealth = vi.spyOn(axios, 'patch').mockImplementation(async (url, body) => {
      expect(new URL(String(url)).pathname).toBe('/v4/connect/qualified/credential/health');
      const patch = QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse(body);
      expect(patch.ref).toEqual(account);
      expect(patch.expectedCredentialRevision).toBe(grant.credentialRevision);
      grant = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ...grant, health: patch.health });
      return { status: 200, data: { success: true, credentialRevision: grant.credentialRevision, configurationRevision: null } };
    });
    onTestFinished(() => {
      getCredential.mockRestore();
      replaceCredential.mockRestore();
      updateCredentialHealth.mockRestore();
    });
    const credentials = { token: 'fixture', encryption: null };
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
      credentials,
      getAccountEncryptionMode: async () => 'plain',
      resolveServerFeaturesSnapshot: () => snapshot,
      attemptTransactions: createQualifiedConnectedAccountAttemptTransactionAdapters({
        credentials, getAccountEncryptionMode: async () => 'plain',
        requestCurrentness: createAccountEncryptionCurrentnessRequestFixture(credentials),
        api: createConnectedAccountAttemptTransactionApiBoundary(),
      }),
      secrets: { admit: async () => undefined, has: async () => false, read: async () => null },
    });
    const complete: Extract<
      Extract<ConnectedAccountRuntimeRegistration, { realm?: 'daemon' }>['runtime']['authentication']['modes'][string],
      { kind: 'manual' }
    >['complete'] = async ({ fields }, context) => {
      if (typeof fields.token !== 'string') throw new Error('manual token is required');
      await context.attemptCredentials.set('token', fields.token);
      return { status: 'connected', displayName: 'Fixture account', scopes: [] };
    };
    const runtimeLease = Object.freeze({
      ref: service,
      descriptor: manualDescriptor,
      ...runtimeIdentity,
      runtime: {
        authentication: { modes: { manual: { kind: 'manual' as const, complete } } },
        refresh: async () => ({ status: 'connected' as const }),
        revoke: async () => ({ status: 'remoteUnsupported' as const }),
        status: async () => ({ status: 'connected' as const }),
        materialize: async () => ({ kind: 'environment' as const, env: {} }),
      },
      isCurrent: () => true,
    });
    const invoker = createConnectedAccountHostRuntimeInvoker({
      resolveRuntime: async () => runtimeLease,
      resolvePlugin: () => ({ version: '1.0.0', hostAccessRequests: [] }),
      resolveHostPolicy: () => ({
        hostAccess: [], serviceBinding: createPluginInvocationServiceBinding(runtimeIdentity.occurrenceId, 'producer'),
      }),
      createServices: () => createUnavailablePluginServices(),
      registerRawForRedaction: () => {},
    });
    const invokeAuthentication = vi.fn(invoker.invokeAuthentication);
    const registry = {
      generation: 'generation-1',
      connectedAccountContributions: {
        // The real registry publishes the same cold facts from `list` and `describe`;
        // a double that omits either makes a cold read look like an absent service.
        list: () => [runtimeLease],
        describe: (ref: PluginContributionRef) => (
          ref.pluginId === service.pluginId && ref.localId === service.localId
            ? runtimeLease
            : null
        ),
      },
      resolveConnectedAccountRuntime: vi.fn(async () => runtimeLease),
      connectedAccountRuntimeInvoker: { invokeAuthentication },
    };
    const lease = () => ({
      registry,
      source: 'active' as const,
      release: vi.fn(async () => undefined),
    });
    const daemon = createConnectedAccountDaemonRuntime({
      reloadController: {
        acquireRuntimeRegistry: vi.fn(async () => lease()),
        tryAcquireRuntimeRegistry: vi.fn(() => lease()),
        isRuntimeRegistryCurrent: vi.fn(() => true),
      } as unknown as PluginReloadController,
      persistence,
      configurationConsequences: {
        assertAvailable: vi.fn(),
        apply: vi.fn(),
      },
      revocation: {} as never,
    });

    const activeAttempt = await daemon.execute({
      operation: 'beginReconnect',
      account,
    });
    expect(activeAttempt).toEqual({
      status: 'awaitingManual',
      attemptId: expect.any(String),
    });
    expect(getCredential).toHaveBeenCalled();
    if (activeAttempt.status !== 'awaitingManual') {
      throw new Error('manual attempt did not start');
    }
    snapshot = undefined;
    await expect(daemon.execute({
      operation: 'submitManual',
      attemptId: activeAttempt.attemptId,
      fields: { token: 'secret' },
    })).resolves.toEqual({
      status: 'unavailable',
      attemptId: activeAttempt.attemptId,
      code: 'connected_account_capability_indeterminate',
    });
    expect(invokeAuthentication).not.toHaveBeenCalled();
    const events = logInfo.mock.calls
      .filter(([message]) => message === '[DAEMON RUN] Connected Account authentication attempt')
      .map(([, event]) => event);
    expect(events).toContainEqual(expect.objectContaining({
      operation: 'submitManual',
      serviceId: 'acme.accounts/work',
      status: 'unavailable',
      code: 'connected_account_capability_indeterminate',
      settlementPhase: 'notPrepared',
      attemptCorrelationHash: expect.any(String),
    }));
    expect(JSON.stringify(events)).not.toContain(activeAttempt.attemptId);
    expect(JSON.stringify(events)).not.toContain('secret');
    expect(replaceCredential).not.toHaveBeenCalled();

    snapshot = qualifiedAccountFeatures;
    const retry = await daemon.execute({ operation: 'beginReconnect', account });
    if (retry.status !== 'awaitingManual') throw new Error('manual reconnect did not start');
    await expect(daemon.execute({
      operation: 'submitManual', attemptId: retry.attemptId, fields: { token: 'replacement-token' },
    })).resolves.toMatchObject({ status: 'connected', account });
    expect(grant).toMatchObject({
      credentialRevision: nextRevision,
      health: { status: 'connected', reconnectRequired: false },
      content: { t: 'plain', v: { values: { token: 'replacement-token' } } },
    });
    expect(replaceCredential).toHaveBeenCalledOnce();
    logInfo.mockRestore();
  });

  it('rejects an unsupported account-list peer before acquiring plugin runtime', async () => {
    const unsupported = Object.assign(
      new Error('exact peer does not support this service'),
      { code: 'connected_account_service_identity_unsupported' },
    );
    const acquireRuntimeRegistry = vi.fn();
    const daemon = createConnectedAccountDaemonRuntime({
      reloadController: {
        acquireRuntimeRegistry,
      } as unknown as PluginReloadController,
      persistence: {
        profiles: { list: vi.fn(async () => []) },
        configuration: {
          read: vi.fn(async () => null),
          replace: vi.fn(),
          destroyAttempt: vi.fn(),
          secrets: {
            admit: vi.fn(async () => undefined),
            has: vi.fn(async () => false),
            read: vi.fn(async () => null),
          },
        },
        attempts: {
          accounts: { readExact: vi.fn(async () => null) },
          oauth: { create: vi.fn() },
          settlement: { settle: vi.fn() },
        },
      } as unknown as ConnectedAccountDaemonPersistence,
      resolvePeerOperationTransport: vi.fn(() => {
        throw unsupported;
      }),
      configurationConsequences: {
        assertAvailable: vi.fn(),
        apply: vi.fn(),
      },
      revocation: {} as never,
    });

    await expect(daemon.control({
      operation: 'describeService',
      service,
      requiredOperation: 'account_list',
    })).resolves.toEqual({
      status: 'unavailable',
      code: 'connected_account_service_identity_unsupported',
    });
    expect(acquireRuntimeRegistry).not.toHaveBeenCalled();
  });

  it('carries a typed control failure cause on the unavailable response', async () => {
    const daemon = createConnectedAccountDaemonRuntime({
      reloadController: { acquireRuntimeRegistry: vi.fn() } as unknown as PluginReloadController,
      persistence: {
        profiles: { list: vi.fn(async () => []) },
        configuration: { read: vi.fn(async () => null), replace: vi.fn(), destroyAttempt: vi.fn(),
          secrets: { admit: vi.fn(async () => undefined), has: vi.fn(async () => false), read: vi.fn(async () => null) } },
        attempts: { accounts: { readExact: vi.fn(async () => null) }, oauth: { create: vi.fn() }, settlement: { settle: vi.fn() } },
      } as unknown as ConnectedAccountDaemonPersistence,
      resolvePeerOperationTransport: vi.fn(() => {
        throw new PluginError({ code: 'acme_peer_unreachable', message: 'Acme peer did not answer.',
          remediation: { kind: 'retry' } });
      }),
      configurationConsequences: { assertAvailable: vi.fn(), apply: vi.fn() },
      revocation: {} as never,
    });

    await expect(daemon.control({ operation: 'describeService', service, requiredOperation: 'account_list' }))
      .resolves.toEqual({
        status: 'unavailable',
        code: 'acme_peer_unreachable',
        diagnostic: { code: 'acme_peer_unreachable', severity: 'error', message: 'Acme peer did not answer.',
          remediation: { kind: 'retry' }, details: { failureCause: expect.objectContaining({ errorCode: 'acme_peer_unreachable' }) } },
      });
  });

  it('retries local home cleanup after the Home settles a guarded account removal', async () => {
    const githubService = Object.freeze({
      pluginId: 'happier.scm.forge.github',
      localId: 'github-account',
    });
    const githubAccount = Object.freeze({
      service: githubService,
      accountId: 'work',
    });
    const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const deleteCredential = vi.spyOn(axios, 'delete').mockImplementation(async url => {
      const requested = new URL(String(url));
      expect(requested.pathname).toBe('/v4/connect/qualified/credential');
      expect(JSON.parse(requested.searchParams.get('ref') ?? 'null')).toEqual(githubAccount);
      expect(requested.searchParams.get('expectedCredentialRevision')).toBe(credentialRevision);
      expect(requested.searchParams.get('cleanupGroupReferences')).toBe('true');
      return { status: 200, data: { success: true } };
    });
    onTestFinished(() => deleteCredential.mockRestore());
    const activeServerDir = await createTempDir('happier-account-cleanup-');
    onTestFinished(async () => { await removeTempDir(activeServerDir); });
    const home = resolveConnectedServiceAccountHomesDir({
      activeServerDir, serviceId: buildQualifiedPluginContributionKey(githubService), profileId: githubAccount.accountId,
    });
    await mkdir(dirname(home), { recursive: true });
    await writeFile(home, 'unavailable-directory');
    const cleanupScheduler = new ConnectedServiceGroupHomeCleanupScheduler({ activeServerDir, hasLiveTarget: () => false });
    const invokeWithReceipt = vi.fn(async () => ({
      result: { status: 'remoteUnsupported' as const },
      basis: { credentialRevision },
    }));
    const daemon = createConnectedAccountDaemonRuntime({
      reloadController: {} as PluginReloadController,
      persistence: {
        profiles: { list: vi.fn(async () => []) },
        configuration: {
          read: vi.fn(async () => null),
          replace: vi.fn(),
          destroyAttempt: vi.fn(),
          secrets: {
            admit: vi.fn(async () => undefined),
            has: vi.fn(async () => false),
            read: vi.fn(async () => null),
          },
        },
        attempts: {
          accounts: { readExact: vi.fn(async () => null) },
          oauth: { create: vi.fn() },
          settlement: { settle: vi.fn() },
        },
      } as unknown as ConnectedAccountDaemonPersistence,
      resolvePeerOperationTransport: input => resolveQualifiedConnectedAccountPeerOperationTransport({
        ...input, snapshot: qualifiedAccountFeatures,
      }),
      configurationConsequences: {
        assertAvailable: vi.fn(),
        apply: vi.fn(),
      },
      revocation: {
        token: 'token-1',
        establishedRuntimeOwner: {
          invokeWithReceipt,
          invoke: async () => { throw new Error('not used by revoke'); },
        } as unknown as Pick<
          QualifiedConnectedAccountEstablishedRuntimeOwner,
          'invoke' | 'invokeWithReceipt' | 'readCredentialRevision'
        >,
        resolveV4Support: () => 'advertised',
        resolveRemovalReviewSupport: () => 'absent',
        cleanupAccountHomes: account => scheduleRevokedConnectedAccountHomeCleanup(cleanupScheduler, account),
      },
    });

    await expect(daemon.control({
      operation: 'revokeAccount',
      account: githubAccount,
      cleanupGroupReferences: true,
    })).resolves.toEqual({
      status: 'revoked',
      account: githubAccount,
      remoteStatus: 'remoteUnsupported',
    });
    expect(invokeWithReceipt).toHaveBeenCalledWith({ account: githubAccount, operation: { kind: 'revoke' } });
    await expect(cleanupScheduler.cleanupPendingDeletedGroupHomes()).rejects.toMatchObject({ code: 'ENOTDIR' });
    await unlink(home);
    await expect(cleanupScheduler.cleanupPendingDeletedGroupHomes()).resolves.toEqual([{ cleaned: true, path: home }]);
    await expect(cleanupScheduler.cleanupPendingDeletedGroupHomes()).resolves.toEqual([]);
    expect(deleteCredential).toHaveBeenCalledOnce();
  });

  it('returns the committed revocation when the caller aborts inside credential deletion', async () => {
    const controller = new AbortController();
    const manual = createManualTokenConnectedAccount({
      name: 'Acme', keyDescription: 'an Acme key', codePrefix: 'acme', headers: [],
      probe: { async verify() { throw new Error('Revocation does not probe the vendor'); } },
    });
    const deleteCredential = vi.fn(async () => {
      controller.abort();
      return { success: true as const };
    });
    const runtimeLease = Object.freeze({
      ref: service,
      descriptor,
      ...runtimeIdentity,
      runtime: {},
      isCurrent: () => true,
    });
    const lease = () => ({
      registry: {
        generation: 'generation-1',
        connectedAccountContributions: {
          list: () => [runtimeLease],
          describe: (ref: PluginContributionRef) => (
            ref.pluginId === service.pluginId && ref.localId === service.localId
              ? runtimeLease
              : null
          ),
        },
        resolveConnectedAccountRuntime: vi.fn(async () => runtimeLease),
      },
      source: 'active' as const,
      release: vi.fn(async () => undefined),
    });
    const runtime = createConnectedAccountDaemonRuntime({
      reloadController: {
        acquireRuntimeRegistry: vi.fn(async () => lease()),
        tryAcquireRuntimeRegistry: vi.fn(() => lease()),
        isRuntimeRegistryCurrent: vi.fn(() => true),
      } as unknown as PluginReloadController,
      persistence: {
        profiles: { list: vi.fn(async () => []) },
        configuration: {
          read: vi.fn(async () => null),
          replace: vi.fn(),
          destroyAttempt: vi.fn(),
          secrets: { admit: vi.fn(async () => undefined), has: vi.fn(async () => false), read: vi.fn(async () => null) },
        },
        attempts: {
          accounts: { readExact: vi.fn(async () => null) },
          oauth: { create: vi.fn() },
          settlement: { settle: vi.fn() },
        },
      } as unknown as ConnectedAccountDaemonPersistence,
      configurationConsequences: { assertAvailable: vi.fn(), apply: vi.fn() },
      revocation: {
        token: 'token-1',
        establishedRuntimeOwner: {
          invokeWithReceipt: vi.fn(async () => ({
            // The stand-in host invokes the actual SDK callback at the vendor port.
            result: await manual.runtime.revoke({ signal: controller.signal } as Parameters<typeof manual.runtime.revoke>[0]),
            basis: {
              credentialRevision: 'credential-1',
              credentialConfigurationRevision: 'configuration-1',
              runtimeConfigurationRevision: 'configuration-1',
              generation: 'generation-1',
              immutableGenerationId: 'artifact-1',
              isCurrent: () => true,
              prepareCredentialReplacement: () => {
                throw new Error('not used by revoke');
              },
            },
          })),
          invoke: async () => { throw new Error('not used by revoke'); },
        } as unknown as Pick<
          QualifiedConnectedAccountEstablishedRuntimeOwner,
          'invoke' | 'invokeWithReceipt' | 'readCredentialRevision'
        >,
        resolveV4Support: () => 'advertised',
        resolveRemovalReviewSupport: () => 'absent',
        deleteCredential,
      },
    });

    const reply = await runtime.control({
      operation: 'revokeAccount',
      account,
      cleanupGroupReferences: true,
    }, { signal: controller.signal });
    expect(ConnectedAccountRevokeResponseV1Schema.parse(reply)).toEqual({
      status: 'revoked',
      account,
      remoteStatus: 'remoteUnsupported',
      revocationInstruction: 'Revoke this key in the Acme dashboard.',
    });
    expect(deleteCredential).toHaveBeenCalledOnce();
  });

  it('completes the post-commit configuration consequence when the caller aborts at commit', async () => {
    const controller = new AbortController();
    const target = Object.freeze({
      kind: 'service' as const,
      service,
      modeId: 'oauth',
    });
    let record: ConnectedAccountConfigurationRecord = {
      revision: 'configuration-1',
      values: { endpoint: 'https://old.example.test' },
      secretRefs: { clientSecret: 'saved-secret-1' },
    };
    const replaceForControl = vi.fn(async () => {
      record = {
        revision: 'configuration-2',
        values: { endpoint: 'https://new.example.test' },
        secretRefs: { clientSecret: 'saved-secret-1' },
      };
      controller.abort();
      return { status: 'committed' as const, record };
    });
    const applyConfigurationConsequence = vi.fn<ConfigurationConsequenceApply>(
      async () => undefined,
    );
    const runtimeLease = Object.freeze({
      ref: service,
      descriptor,
      ...runtimeIdentity,
      runtime: {},
      isCurrent: () => true,
    });
    const lease = () => ({
      registry: {
        generation: 'generation-1',
        connectedAccountContributions: {
          list: () => [runtimeLease],
          describe: (ref: PluginContributionRef) => (
            ref.pluginId === service.pluginId && ref.localId === service.localId
              ? runtimeLease
              : null
          ),
        },
        resolveConnectedAccountRuntime: vi.fn(async () => runtimeLease),
      },
      source: 'active' as const,
      release: vi.fn(async () => undefined),
    });
    const runtime = createConnectedAccountDaemonRuntime({
      reloadController: {
        acquireRuntimeRegistry: vi.fn(async () => lease()),
        tryAcquireRuntimeRegistry: vi.fn(() => lease()),
        isRuntimeRegistryCurrent: vi.fn(() => true),
      } as unknown as PluginReloadController,
      persistence: {
        profiles: {
          list: vi.fn(async () => [{
            ref: account,
            status: 'connected' as const,
            authenticationModeId: 'oauth',
            revisionSemantics: 'revisioned' as const,
            credentialRevision: 'credential-1',
            configurationReady: true,
            configurationRevision: null,
            scopes: [],
          }]),
        },
        configuration: {
          read: vi.fn(async () => record),
          replaceForControl,
          replace: vi.fn(),
          destroyAttempt: vi.fn(),
          secrets: {
            admit: vi.fn(async () => undefined),
            has: vi.fn(async (id: string) => id.startsWith('saved-secret-')),
            read: vi.fn(async () => 'secret'),
          },
        },
        attempts: {
          accounts: { readExact: vi.fn(async () => null) },
          oauth: { create: vi.fn() },
          settlement: { settle: vi.fn() },
        },
      } as unknown as ConnectedAccountDaemonPersistence,
      configurationConsequences: {
        assertAvailable: vi.fn(async () => undefined),
        apply: applyConfigurationConsequence,
      },
      revocation: {} as never,
    });

    await expect(runtime.control({
      operation: 'replaceConfiguration',
      target,
      expectedRevision: 'configuration-1',
      values: { endpoint: 'https://new.example.test' },
      secretValues: {},
    }, { signal: controller.signal })).resolves.toMatchObject({
      status: 'configurationCommitted',
      target,
      configuration: { revision: 'configuration-2' },
    });
    expect(applyConfigurationConsequence).toHaveBeenCalledTimes(1);
    expect(applyConfigurationConsequence).toHaveBeenCalledWith({
      account,
      authenticationModeId: 'oauth',
      configurationScope: 'service',
      behavior: 'refresh',
      runtimeConfigurationRevision: 'configuration-2',
    });
  });

  it('describes one current qualified service and owns normalized configuration read/replace', async () => {
    const records = new Map<string, ConnectedAccountConfigurationRecord>();
    let nextRevision = 2;
    const key = (target: ConnectedAccountConfigurationTarget) =>
      JSON.stringify(target);
    const target = Object.freeze({
      kind: 'service' as const,
      service,
      modeId: 'oauth',
    });
    records.set(key(target), {
      revision: 'configuration-1',
      values: { endpoint: 'https://old.example.test' },
      secretRefs: { clientSecret: 'saved-secret-1' },
    });
    const secondAccount = Object.freeze({
      service,
      accountId: 'account-2',
    });
    const otherModeAccount = Object.freeze({
      service,
      accountId: 'account-other-mode',
    });
    const foreignAccount = Object.freeze({
      service: {
        pluginId: 'other.accounts',
        localId: service.localId,
      },
      accountId: 'account-foreign',
    });
    const listProfiles = vi.fn(async () => [{
      ref: account,
      status: 'connected' as const,
      authenticationModeId: 'oauth',
      revisionSemantics: 'revisioned' as const,
      credentialRevision: 'credential-1',
      configurationReady: true,
      configurationRevision: null,
      scopes: [],
    }, {
      ref: secondAccount,
      status: 'connected' as const,
      authenticationModeId: 'oauth',
      revisionSemantics: 'revisioned' as const,
      credentialRevision: 'credential-2',
      configurationReady: true,
      configurationRevision: null,
      scopes: [],
    }, {
      ref: otherModeAccount,
      status: 'connected' as const,
      authenticationModeId: 'account-oauth',
      revisionSemantics: 'revisioned' as const,
      credentialRevision: 'credential-3',
      configurationReady: true,
      configurationRevision: 'account-configuration-1',
      scopes: [],
    }, {
      ref: foreignAccount,
      status: 'connected' as const,
      authenticationModeId: 'oauth',
      revisionSemantics: 'revisioned' as const,
      credentialRevision: 'credential-4',
      configurationReady: true,
      configurationRevision: null,
      scopes: [],
    }]);
    const readExact = vi.fn<
      ConnectedAccountDaemonPersistence['attempts']['accounts']['readExact']
    >(async () => ({
      account,
      authenticationModeId: 'oauth',
      credentialRevision: 'credential-1',
      configurationRevision: 'configuration-1',
    }));
    const persistence: ConnectedAccountDaemonPersistence = {
      profiles: {
        list: listProfiles,
      },
      configuration: {
        read: vi.fn(async (configurationTarget) =>
          records.get(key(configurationTarget)) ?? null),
        replaceForControl: vi.fn(async (input) => {
          const current = records.get(key(input.target)) ?? null;
          if ((current?.revision ?? null) !== input.expectedRevision) {
            return { status: 'conflict' as const };
          }
          const record = {
            revision: `configuration-${nextRevision++}`,
            values: input.values,
            secretRefs: Object.freeze({
              ...input.currentSecretRefs,
              ...Object.fromEntries(
                Object.keys(input.secretValues).map((fieldId) => [
                  fieldId,
                  `saved-secret-${nextRevision}`,
                ]),
              ),
            }),
          };
          records.set(key(input.target), record);
          return { status: 'committed' as const, record };
        }),
        replace: vi.fn(async (input) => {
          const current = records.get(key(input.target)) ?? null;
          if ((current?.revision ?? null) !== input.expectedRevision) {
            return { status: 'conflict' as const };
          }
          const record = {
            revision: `configuration-${nextRevision++}`,
            ...input.replacement,
          };
          records.set(key(input.target), record);
          return { status: 'committed' as const, record };
        }),
        destroyAttempt: vi.fn(),
        secrets: {
          admit: vi.fn(async () => undefined),
          has: vi.fn(async (id) => id.startsWith('saved-secret-')),
          read: vi.fn(async () => 'secret'),
        },
      },
      attempts: {
        accounts: {
          readExact,
        },
        oauth: {
          create: vi.fn(),
        },
        settlement: {
          settle: vi.fn(),
        },
      },
    };
    const runtimeLease = Object.freeze({
      ref: service,
      descriptor,
      ...runtimeIdentity,
      runtime: {},
      isCurrent: () => true,
    });
    const registry = {
      generation: 'generation-1',
      connectedAccountContributions: {
        // The real registry publishes the same cold facts from `list` and `describe`;
        // a double that omits either makes a cold read look like an absent service.
        list: () => [runtimeLease],
        describe: (ref: PluginContributionRef) => (
          ref.pluginId === service.pluginId && ref.localId === service.localId
            ? runtimeLease
            : null
        ),
      },
      resolveConnectedAccountRuntime: vi.fn(async () => runtimeLease),
      connectedAccountRuntimeInvoker: {
        invokeAuthentication: vi.fn(),
      },
    };
    const release = vi.fn(async () => undefined);
    const lease = () => ({
      registry,
      source: 'active' as const,
      release,
    });
    const reloadController = {
      acquireRuntimeRegistry: vi.fn(async () => lease()),
      tryAcquireRuntimeRegistry: vi.fn(() => lease()),
      isRuntimeRegistryCurrent: vi.fn(() => true),
    } as unknown as PluginReloadController;
    const deleteCredential = vi.fn(async () => ({ success: true as const }));
    const establishedRuntimeOwner = {
      invokeWithReceipt: vi.fn(async () => ({
        result: { status: 'remoteUnsupported' as const },
        basis: {
          credentialRevision: 'credential-1',
          credentialConfigurationRevision: 'configuration-1',
          runtimeConfigurationRevision: 'configuration-1',
          generation: 'generation-1',
          immutableGenerationId: 'artifact-1',
          isCurrent: () => true,
          prepareCredentialReplacement: () => {
            throw new Error('not used by revoke');
          },
        },
      })),
      invoke: async () => { throw new Error('not used by revoke'); },
    } as unknown as Pick<
      QualifiedConnectedAccountEstablishedRuntimeOwner,
      'invoke' | 'invokeWithReceipt' | 'readCredentialRevision'
    >;
    let releaseConsequence!: () => void;
    const consequenceGate = new Promise<void>((resolve) => {
      releaseConsequence = resolve;
    });
    const assertConfigurationConsequenceAvailable = vi.fn(
      async () => undefined,
    );
    const applyConfigurationConsequence = vi.fn<
      ConfigurationConsequenceApply
    >(async (input) => {
      if (input.account.accountId === account.accountId) {
        await consequenceGate;
      }
    });
    const resolvePeerOperationTransport = vi.fn(
      (input: Omit<Parameters<typeof resolveQualifiedConnectedAccountPeerOperationTransport>[0], 'snapshot' | 'serverContract'>) =>
        resolveQualifiedConnectedAccountPeerOperationTransport({ ...input, snapshot: qualifiedAccountFeatures }),
    );
    const runtime = createConnectedAccountDaemonRuntime({
      reloadController,
      persistence,
      resolvePeerOperationTransport,
      configurationConsequences: {
        assertAvailable: assertConfigurationConsequenceAvailable,
        apply: applyConfigurationConsequence,
      },
      revocation: {
        token: 'token-1',
        establishedRuntimeOwner,
        resolveV4Support: () => 'advertised',
        resolveRemovalReviewSupport: () => 'absent',
        deleteCredential,
      },
    });

    await expect(runtime.control({
      operation: 'describeService',
      service,
      requiredOperation: 'account_list',
    })).resolves.toMatchObject({
      status: 'described',
      service,
      descriptor: { id: 'work', title: 'Acme Work' },
      occurrenceId: runtimeIdentity.occurrenceId,
      sourceCustody: runtimeIdentity.sourceCustody,
      operationTransport: { kind: 'v4' },
      accounts: expect.arrayContaining([
        expect.objectContaining({ ref: account, credentialRevision: 'credential-1' }),
      ]),
    });
    expect(listProfiles).toHaveBeenCalledWith(service);
    expect(resolvePeerOperationTransport).toHaveBeenCalledWith({
      service,
      operation: 'account_list',
    });
    await expect(runtime.control({
      operation: 'readConfiguration',
      target: { kind: 'service', service, modeId: 'oauth' },
    })).resolves.toMatchObject({
      status: 'configuration',
      target,
      mode: { id: 'oauth' },
      configuration: {
        status: 'ready',
        revision: 'configuration-1',
        values: { endpoint: 'https://old.example.test' },
        configuredSecretFieldIds: ['clientSecret'],
      },
    });
    await expect(runtime.control({
      operation: 'replaceConfiguration',
      target: { kind: 'service', service, modeId: 'oauth' },
      expectedRevision: 'configuration-1',
      values: { endpoint: 'https://new.example.test/path' },
      secretValues: {},
    })).resolves.toEqual({
      status: 'unavailable',
      code: 'connected_account_configuration_invalid',
    });
    expect(persistence.configuration.replaceForControl).not.toHaveBeenCalled();
    expect(applyConfigurationConsequence).not.toHaveBeenCalled();
    expect(records.get(key(target))).toMatchObject({
      revision: 'configuration-1',
      values: { endpoint: 'https://old.example.test' },
    });
    const replacementPromise = runtime.control({
      operation: 'replaceConfiguration',
      target: { kind: 'service', service, modeId: 'oauth' },
      expectedRevision: 'configuration-1',
      values: { endpoint: 'new.example.test' },
      secretValues: { clientSecret: 'replacement' },
    });
    let replacementSettled = false;
    void replacementPromise.finally(() => {
      replacementSettled = true;
    });
    await vi.waitFor(() => {
      expect(applyConfigurationConsequence).toHaveBeenCalledTimes(2);
    });
    expect(replacementSettled).toBe(false);
    releaseConsequence?.();
    await expect(replacementPromise).resolves.toMatchObject({
      status: 'configurationCommitted',
      target,
      configuration: {
        status: 'ready',
        revision: 'configuration-2',
        values: { endpoint: 'https://new.example.test' },
        configuredSecretFieldIds: ['clientSecret'],
      },
    });
    expect(applyConfigurationConsequence).toHaveBeenNthCalledWith(1, {
      account,
      authenticationModeId: 'oauth',
      configurationScope: 'service',
      behavior: 'refresh',
      runtimeConfigurationRevision: 'configuration-2',
    });
    expect(applyConfigurationConsequence).toHaveBeenNthCalledWith(2, {
      account: secondAccount,
      authenticationModeId: 'oauth',
      configurationScope: 'service',
      behavior: 'refresh',
      runtimeConfigurationRevision: 'configuration-2',
    });

    listProfiles.mockResolvedValue([]);
    await expect(runtime.control({
      operation: 'replaceConfiguration',
      target: { kind: 'service', service, modeId: 'oauth' },
      expectedRevision: 'configuration-2',
      values: { endpoint: 'https://zero.example.test' },
      secretValues: {},
    })).resolves.toMatchObject({
      status: 'configurationCommitted',
      configuration: { revision: 'configuration-3' },
    });
    expect(applyConfigurationConsequence).toHaveBeenCalledTimes(2);

    const accountTarget = Object.freeze({
      kind: 'account' as const,
      account: otherModeAccount,
      modeId: 'account-oauth',
    });
    records.set(key(accountTarget), {
      revision: 'account-configuration-1',
      values: { tenant: 'old-tenant' },
      secretRefs: {},
    });
    readExact.mockResolvedValue({
      account: otherModeAccount,
      authenticationModeId: 'account-oauth',
      credentialRevision: 'credential-3',
      configurationRevision: 'account-configuration-1',
    });
    listProfiles.mockResolvedValue([{
      ref: account,
      status: 'connected' as const,
      authenticationModeId: 'oauth',
      revisionSemantics: 'revisioned' as const,
      credentialRevision: 'credential-1',
      configurationReady: true,
      configurationRevision: null,
      scopes: [],
    }]);
    const machineId = 'installed-machine';
    const installationId = 'installed-revision';
    const rpc = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'e2ee', encryptionKey: new Uint8Array(32),
      encryptionVariant: 'dataKey', logger: () => {} });
    registerMachineConnectedAccountRpcHandlers({ machineId, rpcHandlerManager: rpc, getRuntime: () => runtime });
    const home = vi.spyOn(machineRpc, 'callExactMachineRpc').mockRejectedValue(readSignedHomeAuthorizationHttpError(403,
      { error: 'action_forbidden', authorizationRefusal: 'verification_purpose' }, `/v1/machines/${machineId}`));
    const transport = createCliMachineActionTransport({
      credentials: { token: 'installed-credential', encryption: null, credentialProvenance: 'stored_session' },
      serverId: 'home', serverIdentityId: 'home-identity', serverHttpBaseUrl: 'https://home.invalid',
      externalActionMachineInstallationId: installationId, externalActionMachineRequestPrivateKey: new Uint8Array(64),
      machineActionDirectTargetTransport: { machineId, invoke: (method, request, options) => rpc.invokeLocal(method, request, options) },
    });
    const targetMachine = { kind: 'machine' as const, machineId };
    const exactAccount = { kind: 'account' as const, account: otherModeAccount };
    const callSigned = (actionId: string, command: Readonly<Record<string, unknown>>, actorAccountId = 'owner') => {
      const machineAdmission = { actorAccountId, custodianAccountId: 'owner', machineId, installationId,
        role: 'manage' as const, encryptionMode: 'e2ee' as const };
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'receiving-admission',
        binding: { accountId: actorAccountId, custodianAccountId: 'owner', principalId: 'principal', credentialId: 'credential',
          grant: API_TOKEN_FULL_GRANT_V1, accountEncryptionMode: 'e2ee', machineId, installationId, actionId,
          requestId: 'configuration-request', target: targetMachine, serverIdentityId: 'home-identity',
          requestEnvelopeDigest: 'a'.repeat(43) } });
      const context = { surface: 'cli', authority: 'present_user', serverId: 'home', actionRequestId: 'configuration-request',
        machineAdmission, externalActionExecutionAuthorization: authorization, externalActionTarget: targetMachine } satisfies RpcActionExecutorContext;
      return transport.callMachineAction({ machineId, serverId: 'home', method: CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD,
        effectActionId: actionId, request: { v: 1, machineId, command }, context, exactMachine: true });
    };
    const replaceAccount = { operation: 'replaceConfiguration', target: exactAccount,
      expectedRevision: 'account-configuration-1', values: { tenant: 'new-tenant' }, secretValues: {} };
    try {
      await expect(callSigned('connectedServices.configuration.replace', replaceAccount, 'another-person'))
        .rejects.toMatchObject({ code: 'action_forbidden' });
      await expect(callSigned('connectedServices.configuration.get', replaceAccount))
        .rejects.toMatchObject({ code: 'action_forbidden' });
      await expect(callSigned('connectedServices.configuration.replace', replaceAccount)).resolves.toMatchObject({
        status: 'configurationCommitted', target: exactAccount, configuration: { revision: 'configuration-4' },
      });
      await expect(callSigned('connectedServices.configuration.get', { operation: 'readConfiguration', target: exactAccount }))
        .resolves.toMatchObject({ status: 'configuration', target: exactAccount,
          configuration: { revision: 'configuration-4', values: { tenant: 'new-tenant' } } });
    } finally {
      home.mockRestore();
    }
    expect(applyConfigurationConsequence).toHaveBeenLastCalledWith({
      account: otherModeAccount,
      authenticationModeId: 'account-oauth',
      configurationScope: 'account',
      behavior: 'reconnect',
      runtimeConfigurationRevision: 'configuration-4',
    });

    assertConfigurationConsequenceAvailable.mockRejectedValueOnce(
      Object.assign(
        new Error('Configuration consequence unavailable'),
        { code: 'connected_account_configuration_consequence_unavailable' },
      ),
    );
    await expect(runtime.control({
      operation: 'replaceConfiguration',
      target: { kind: 'account', account: otherModeAccount },
      expectedRevision: 'configuration-4',
      values: { tenant: 'unavailable-tenant' },
      secretValues: {},
    })).resolves.toEqual({
      status: 'unavailable',
      code: 'connected_account_configuration_consequence_unavailable',
    });
    expect(records.get(key(accountTarget))).toMatchObject({
      revision: 'configuration-4',
      values: { tenant: 'new-tenant' },
    });

    listProfiles.mockResolvedValue([{
      ref: account,
      status: 'connected' as const,
      authenticationModeId: 'oauth',
      revisionSemantics: 'revisioned' as const,
      credentialRevision: 'credential-1',
      configurationReady: true,
      configurationRevision: null,
      scopes: [],
    }, {
      ref: secondAccount,
      status: 'connected' as const,
      authenticationModeId: 'oauth',
      revisionSemantics: 'revisioned' as const,
      credentialRevision: 'credential-2',
      configurationReady: true,
      configurationRevision: null,
      scopes: [],
    }]);
    applyConfigurationConsequence.mockRejectedValueOnce(
      Object.assign(
        new Error('First account consequence unavailable'),
        { code: 'connected_account_configuration_consequence_unavailable' },
      ),
    );
    await expect(runtime.control({
      operation: 'replaceConfiguration',
      target: { kind: 'service', service, modeId: 'oauth' },
      expectedRevision: 'configuration-3',
      values: { endpoint: 'https://partial.example.test' },
      secretValues: {},
    })).resolves.toEqual({
      status: 'unavailable',
      code: 'connected_account_configuration_consequence_unavailable',
    });
    expect(applyConfigurationConsequence).toHaveBeenCalledTimes(5);
    expect(applyConfigurationConsequence.mock.calls.slice(-2).map(
      ([input]) => input.account,
    )).toEqual([account, secondAccount]);
    expect(records.get(key(target))).toMatchObject({
      revision: 'configuration-5',
      values: { endpoint: 'https://partial.example.test' },
    });

    applyConfigurationConsequence.mockRejectedValueOnce(
      Object.assign(
        new Error('First account consequence is stale'),
        { code: 'connected_account_configuration_consequence_stale' },
      ),
    );
    await expect(runtime.control({
      operation: 'replaceConfiguration',
      target: { kind: 'service', service, modeId: 'oauth' },
      expectedRevision: 'configuration-5',
      values: { endpoint: 'https://stale.example.test' },
      secretValues: {},
    })).resolves.toEqual({
      status: 'conflict',
      code: 'connected_account_configuration_consequence_stale',
    });
    expect(applyConfigurationConsequence).toHaveBeenCalledTimes(7);
    expect(applyConfigurationConsequence.mock.calls.slice(-2).map(
      ([input]) => input.account,
    )).toEqual([account, secondAccount]);
    expect(records.get(key(target))).toMatchObject({
      revision: 'configuration-6',
      values: { endpoint: 'https://stale.example.test' },
    });
    deleteCredential.mockClear();
    await expect(runtime.control({
      operation: 'revokeAccount', account, cleanupGroupReferences: true,
      remoteOnlyForErasure: true,
    })).resolves.toEqual({ status: 'remoteOnly', account, remoteStatus: 'remoteUnsupported' });
    expect(deleteCredential).not.toHaveBeenCalled();
    await expect(runtime.control({
      operation: 'revokeAccount',
      account,
      cleanupGroupReferences: true,
    })).resolves.toEqual({
      status: 'revoked',
      account,
      remoteStatus: 'remoteUnsupported',
    });
    expect(deleteCredential).toHaveBeenCalledWith({
      token: 'token-1',
      deletion: {
        ref: account,
        expectedCredentialRevision: 'credential-1',
        cleanupGroupReferences: true,
      },
    });
  });

  describe('describeService over the real connected-account contribution registry', () => {
    // describeService must answer from the descriptor alone. Every provider entry
    // point throws so an accidental invocation fails the test loudly.
    const unreached = (): never => {
      throw new Error('describeService must not enter the connected-account provider');
    };
    const publishedRuntime: Extract<ConnectedAccountRuntimeRegistration, { realm?: 'daemon' }>['runtime'] = {
      authentication: {
        modes: {
          oauth: {
            kind: 'oauthAuthorizationCode',
            begin: unreached,
            complete: unreached,
            cancel: unreached,
          },
          'account-oauth': {
            kind: 'oauthDeviceCode',
            begin: unreached,
            poll: unreached,
            cancel: unreached,
          },
        },
      },
      refresh: unreached,
      revoke: unreached,
      status: unreached,
      materialize: unreached,
    };

    function createDaemonOverRealRegistry(input: Readonly<{
      published: boolean;
      generationCurrent(): boolean;
      replaceDuringActivation?: boolean;
      replaceSourceDuringActivation?: boolean;
      quota?: boolean;
    }>) {
      const registrations: ConnectedAccountRuntimeRegistration[] = [];
      const activations: string[] = [];
      const occurrenceId = createPluginRuntimeOccurrenceId(service.pluginId);
      let current = true;
      let reloadController: PluginReloadController;
      const contributions = createConnectedAccountContributionRegistry({
        readPluginOccurrenceId: () => occurrenceId,
        readPluginSourceCustody: () => ({
          kind: 'managed',
          immutableGenerationId: 'artifact-1',
          installSource: 'archive',
        }),
        isPluginOccurrenceCurrent: () => current && input.generationCurrent(),
        descriptors: [{
          provenance: 'first_party',
          source: { kind: 'bundled' },
          pluginId: service.pluginId,
          definition: descriptor,
        }] satisfies readonly ResolvedConnectedAccountDescriptorContribution[],
        activateOnDemand: async (ref) => {
          activations.push(ref.localId);
          if (!input.published) return;
          registrations.push({
            pluginId: ref.pluginId,
            occurrenceId,
            localId: ref.localId,
            runtime: input.quota ? { ...publishedRuntime, quota: unreached } : publishedRuntime,
          });
          if (input.replaceDuringActivation) {
            const nextOccurrence = createPluginRuntimeOccurrenceId(service.pluginId);
            const nextContributions = createConnectedAccountContributionRegistry({
              descriptors: [{ provenance: 'first_party', source: { kind: 'bundled' }, pluginId: service.pluginId, definition: descriptor }],
              readPluginOccurrenceId: () => nextOccurrence,
              readPluginSourceCustody: () => ({ ...runtimeIdentity.sourceCustody,
                immutableGenerationId: input.replaceSourceDuringActivation ? 'artifact-2' : 'artifact-1' }),
              isPluginOccurrenceCurrent: () => true,
              activateOnDemand: async () => {},
              readRegistrations: () => [{ pluginId: service.pluginId, occurrenceId: nextOccurrence, localId: service.localId, runtime: publishedRuntime }],
            });
            await reloadController.adoptPreparedRuntimeRegistry({
              registry: { ...registry, connectedAccountContributions: nextContributions, resolveConnectedAccountRuntime: nextContributions.resolve,
                readPluginOccurrenceId: () => nextOccurrence,
                dispose: async () => nextContributions.dispose(),
                fencePluginConsumers: () => {}, retirePluginConsumers: async () => {},
              },
              changedPluginIds: [service.pluginId],
              runningSessionDisposition: 'retainRunningSessions',
            });
          }
        },
        readRegistrations: () => registrations,
      });
      // Empty unrelated catalogs are fixture data; reload/currentness and account
      // admission run through their real owners below.
      const registry = {
        contributes: { agents: [], providers: [], actions: [], resources: [], activationTargets: [] },
        pluginDiagnosticsByPluginId: { [service.pluginId]: [] },
        activatedPluginIds: new Set<string>(),
        readPluginOccurrenceId: () => occurrenceId,
        readPluginSourceCustody: () => runtimeIdentity.sourceCustody,
        connectedAccountContributions: contributions,
        resolveConnectedAccountRuntime: contributions.resolve,
        fencePluginConsumers: () => { current = false; },
        retirePluginConsumers: async () => { current = false; },
        dispose: async () => contributions.dispose(),
      } as unknown as ResolvedExecutablePluginRuntimeRegistry;
      reloadController = createPluginReloadController({ resolveRuntimeRegistry: async () => registry });
      const daemon = createConnectedAccountDaemonRuntime({
        reloadController,
        // Peer negotiation is a transport boundary; executable capability is
        // deliberately resolved by the real contribution registry above.
        resolvePeerOperationTransport: () => ({ kind: 'v4' }),
        persistence: {
          profiles: { list: vi.fn(async () => []) },
          configuration: {
            read: vi.fn(async () => null),
            replace: vi.fn(),
            destroyAttempt: vi.fn(),
            secrets: {
              admit: vi.fn(async () => undefined),
              has: vi.fn(async () => false),
              read: vi.fn(async () => null),
            },
          },
          attempts: {
            listPending: async () => [],
            accounts: { readExact: vi.fn(async () => null) },
            oauth: { create: vi.fn() },
            settlement: { settle: vi.fn() },
          },
        } as unknown as ConnectedAccountDaemonPersistence,
        configurationConsequences: {
          assertAvailable: vi.fn(),
          apply: vi.fn(),
        },
        revocation: {} as never,
      });
      return { daemon, activations };
    }

    it('returns resolved pending attempts through daemon control', async () => {
      const { daemon, activations } = createDaemonOverRealRegistry({
        published: false, generationCurrent: () => true,
      });
      try {
        await expect(daemon.control({ operation: 'listPendingAttempts', service }))
          .resolves.toEqual({ status: 'pendingAttempts', attempts: [] });
        expect(activations).toEqual([]);
      } finally {
        daemon.dispose();
      }
    });

    it.each([false, true])('resolves the current runtime after lazy activation publishes a successor (source changed: %s)', async (changed) => {
      const { daemon } = createDaemonOverRealRegistry({
        published: true, generationCurrent: () => true, replaceDuringActivation: true, replaceSourceDuringActivation: changed,
      });
      await expect(daemon.execute({ operation: 'beginConnect', service, modeId: 'oauth' }))
        .resolves.toMatchObject({ status: 'configurationRequired', missingFieldIds: expect.arrayContaining(['endpoint', 'clientSecret']) });
      daemon.dispose();
    });

    it('describes a declared service from the descriptor without activating its plugin', async () => {
      // `published: false` means activation would publish no runtime. Discovery must
      // not depend on that: the descriptor, occurrence identity and currentness are
      // host-side facts, so the answer is the same and the plugin is never entered.
      const { daemon, activations } = createDaemonOverRealRegistry({
        published: false,
        generationCurrent: () => true,
      });

      await expect(daemon.control({
        operation: 'describeService',
        service,
      })).resolves.toMatchObject({
        status: 'described',
        service,
        occurrenceId: expect.any(String),
        sourceCustody: {
          kind: 'managed',
          immutableGenerationId: 'artifact-1',
        },
      });
      expect(activations).toEqual([]);
    });

    it.each([false, true])('admits quota refresh only when the activated runtime has a quota leaf (quota: %s)', async (quota) => {
      const { daemon, activations } = createDaemonOverRealRegistry({
        published: true,
        generationCurrent: () => true,
        quota,
      });
      try {
        const result = await daemon.control({ operation: 'describeService', service, requiredOperation: 'quota_refresh' });
        if (quota) {
          expect(result).toMatchObject({ status: 'described', operationTransport: { kind: 'v4' } });
          expect(() => assertConnectedAccountOperationTransportV1(result, service, { kind: 'v4' })).not.toThrow();
        } else {
          expect(result).toEqual({ status: 'unavailable', code: 'connected_account_v4_operation_unsupported' });
          expect(() => assertConnectedAccountOperationTransportV1(result, service, { kind: 'v4' }))
            .toThrow(expect.objectContaining({ code: 'connected_account_v4_operation_unsupported' }));
        }
        expect(activations).toEqual([service.localId]);
      } finally {
        daemon.dispose();
      }
    });

    it('reuses the receiving Account admission only for its own quota refresh preparation', async () => {
      const { daemon } = createDaemonOverRealRegistry({ published: true, quota: true, generationCurrent: () => true });
      const machineId = 'installed-machine';
      const installationId = 'installed-revision';
      const actionId = 'connectedServices.quota.refresh';
      const target = { kind: 'machine' as const, machineId };
      const rpc = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'e2ee', encryptionKey: new Uint8Array(32),
        encryptionVariant: 'dataKey', logger: () => {} });
      registerMachineConnectedAccountRpcHandlers({ machineId, rpcHandlerManager: rpc, getRuntime: () => daemon });
      // The Home socket boundary cannot spend the root's Action admission as a new control RPC proof.
      const home = vi.spyOn(machineRpc, 'callExactMachineRpc').mockRejectedValue(new RpcError('Forbidden', 'RPC_FORBIDDEN'));
      const transport = createCliMachineActionTransport({
        credentials: { token: 'installed-credential', encryption: null, credentialProvenance: 'stored_session' },
        serverId: 'home', serverIdentityId: 'home-identity', serverHttpBaseUrl: 'https://home.invalid',
        externalActionMachineInstallationId: installationId, externalActionMachineRequestPrivateKey: new Uint8Array(64),
        machineActionDirectTargetTransport: { machineId, invoke: (method, request, options) => rpc.invokeLocal(method, request, options) },
      });
      const call = (actorAccountId: string, command: Readonly<Record<string, unknown>>) => {
        const machineAdmission = { actorAccountId, custodianAccountId: 'owner', machineId, installationId,
          role: 'manage' as const, encryptionMode: 'e2ee' as const };
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'receiving-admission',
          binding: { accountId: actorAccountId, custodianAccountId: 'owner', principalId: 'api-principal', credentialId: 'api-token', grant: API_TOKEN_FULL_GRANT_V1,
            accountEncryptionMode: 'e2ee', machineId, installationId, actionId, requestId: 'quota-refresh', target,
            serverIdentityId: 'home-identity', requestEnvelopeDigest: 'a'.repeat(43) } });
        const context = { surface: 'api', authority: 'account_automation', serverId: 'home', actionRequestId: 'quota-refresh',
          machineAdmission, externalActionExecutionAuthorization: authorization, externalActionTarget: target } satisfies RpcActionExecutorContext;
        return transport.callMachineAction({ machineId, serverId: 'home', method: CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD,
          effectActionId: actionId, request: { v: 1, machineId, command }, context, exactMachine: true });
      };
      const description = { operation: 'describeService', service, requiredOperation: 'quota_refresh' };
      try {
        await expect(call('owner', description)).resolves.toMatchObject({ status: 'described', service, operationTransport: { kind: 'v4' } });
        await expect(call('another-person', description)).rejects.toMatchObject({ rpcErrorCode: 'RPC_FORBIDDEN' });
        await expect(call('owner', { operation: 'listPendingAttempts', service })).rejects.toMatchObject({ rpcErrorCode: 'RPC_FORBIDDEN' });
      } finally {
        home.mockRestore();
        daemon.dispose();
      }
    });

    it('keeps absent publication distinct from an unsupported quota leaf', async () => {
      const { daemon } = createDaemonOverRealRegistry({ published: false, generationCurrent: () => true });
      try {
        await expect(daemon.control({ operation: 'describeService', service, requiredOperation: 'quota_refresh' }))
          .resolves.toMatchObject({ status: 'unavailable', code: 'connected_account_service_unavailable' });
      } finally {
        daemon.dispose();
      }
    });

    it('does not classify a runtime retired during quota admission as unsupported', async () => {
      const { daemon } = createDaemonOverRealRegistry({
        published: true, generationCurrent: () => true, replaceDuringActivation: true,
      });
      try {
        await expect(daemon.control({ operation: 'describeService', service, requiredOperation: 'quota_refresh' }))
          .resolves.toMatchObject({ code: 'connected_account_runtime_generation_changed' });
      } finally {
        daemon.dispose();
      }
    });

    it('keeps a retired generation distinguishable from an unavailable service', async () => {
      let current = true;
      const { daemon } = createDaemonOverRealRegistry({
        published: true,
        generationCurrent: () => current,
      });
      await expect(daemon.control({
        operation: 'describeService',
        service,
      })).resolves.toMatchObject({ status: 'described', service });

      current = false;
      await expect(daemon.control({
        operation: 'describeService',
        service,
      })).resolves.toEqual({
        status: 'unavailable',
        code: 'connected_account_runtime_generation_changed',
      });
    });

    it('refuses an undeclared service without inventing a runtime for it', async () => {
      const { daemon } = createDaemonOverRealRegistry({
        published: true,
        generationCurrent: () => true,
      });

      await expect(daemon.control({
        operation: 'describeService',
        service: { pluginId: 'acme.accounts', localId: 'not-declared' },
      })).resolves.toEqual({
        status: 'unavailable',
        code: 'connected_account_service_unavailable',
      });
    });
  });
});
