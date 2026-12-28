import { describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createConnectedAccountPurposeMaterializer } from '@happier-dev/cli-common/connectedAccounts';
import { createPlainSessionOwnerMetadataEnvelopeV1, SessionMetadataInactiveModelIntentOwnerPatchV1Schema, SessionOwnerMetadataV1Schema,
  V2SessionRecordSchema, type ConnectedServiceBindingsV2 } from '@happier-dev/protocol';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import { mergeSessionMetadataForStartup } from '@/agent/runtime/mergeSessionMetadataForStartup';
import { projectAgentSessionConfigurationFromMetadataSnapshot } from '@/agent/runtime/sessionConfigOptionOverrideSync';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { HAPPIER_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY, parseSessionConnectedServicesBindingsJson } from '@/agent/runtime/sessionConnectedServicesBindingsEnv';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createAccountSettingsConnectedAccountSecrets, createQualifiedConnectedAccountDaemonPersistence } from '@/daemon/connectedServices/qualifiedConnectedAccountDaemonPersistence';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '@/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import { createConnectedAccountRequestAuthService } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthService';
import { createDaemonQualifiedRequestAuthCallbacks } from '@/daemon/connectedServices/requestAuth/createDaemonQualifiedRequestAuthCallbacks';
import { resolveSessionRuntimeSnapshot } from '@/daemon/sessions/runtimeSnapshot/resolveSessionRuntimeSnapshot';
import { prepareDaemonProviderLaunch } from '@/daemon/spawn/prepareDaemonProviderLaunch';
import { prepareDaemonSpawnChildEnvironment } from '@/daemon/spawn/prepareDaemonSpawnChildEnvironment';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { setSessionModel } from '@/session/services/setSessionModel';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createManagedRunLaunchFixture, materializeRunnerConnectedAccountForTest } from './managedRunLaunch.testkit';
import { prepareProviderLaunch } from './prepareLaunch';
import { createProviderLaunchResourceScope } from './resourceScope';

const service = { pluginId: 'acme.shared-registry', localId: 'accounts' };
const serviceKey = 'acme.shared-registry/accounts';
const purpose = { consumer: { pluginId: 'acme.shared-registry', localId: 'gateway' }, purpose: 'upstream' };
const sessionId = 'c123456789012345678901234';
const usual = 'usual-account';
const picked = 'picked-account';
const account = (accountId: string) => ({ purpose, target: { kind: 'account' as const, account: { service, accountId } } });
const savedAccount = (accountId: string): ConnectedServiceBindingsV2 => ({ v: 2, bindingsByServiceId: {
  [serviceKey]: { source: 'connected', selection: 'profile', profileId: accountId } } });

describe('one model on two accounts of the same service', () => {
  it('asks the vendor with the picked account, picked while running or while stopped, and after a later cold start', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'picked-model-account-' }, async ({ homeDir }) => {
      const vendorSaw: { authorization: string; model: string; effort?: string }[] = [];
      let readAuthorization: (capability: unknown) => Promise<string> = async () => 'none';
      // The vendor. It is told who pays by the header the account gateway would send it.
      const vendor = createServer(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        vendorSaw.push({ authorization: await readAuthorization(request.headers['x-fixture-capability']),
          model: body.model, effort: body.reasoning?.effort });
        response.writeHead(200).end('answered');
      });
      vendor.listen(0, '127.0.0.1');
      await once(vendor, 'listening');
      const address = vendor.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP vendor');
      const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'), happyHomeDir: homeDir,
        physicalGateway: true, sourceEnvelopeTransport: 'cpx-v1', useSavedAccountToken: true,
        upstreamUrl: `http://127.0.0.1:${address.port}/responses`, connectedAccountModels: [{ id: 'example', name: 'Example' }, { id: 'other', name: 'Other' }] });
      const gateway = fixture.gateway!;
      const credentials = { token: 'owner-token', encryption: null };
      const getAccountEncryptionMode = async () => 'plain' as const;
      const persistence = createQualifiedConnectedAccountDaemonPersistence({ credentials, getAccountEncryptionMode,
        secrets: createAccountSettingsConnectedAccountSecrets({ expectedScopeKey: resolveAccountSettingsScopeKey(credentials) }) });
      const established = createQualifiedConnectedAccountEstablishedRuntimeOwner({ credentials,
        reloadController: gateway.controller, getAccountEncryptionMode, configuration: persistence.configuration });
      const unused = async (): Promise<never> => { throw new Error('Unrelated Account operation'); };
      const accounts = createConnectedAccountPurposeBindingOwner({ credentialOwnerAccountId: 'owner',
        store: { read: async () => ({ v: 1, bindings: [] }), update: unused, subscribe: () => ({ dispose() {} }) },
        selectTarget: unused,
        resolveTarget: async (target, signal) => (await gateway.purposeBindingOwner.resolveBindingIntentSelection({
          purpose, target, serviceRefs: [service], signal })).resolved,
        resolveCredentialRevision: (ref, signal) => established.readCredentialRevision({ account: ref, signal }),
        materializeAccount: createConnectedAccountPurposeMaterializer(established),
        projectTargetAccounts: unused, assertTargetAccountMaterializable: unused });
      const requestAuth = createConnectedAccountRequestAuthService({
        ...createDaemonQualifiedRequestAuthCallbacks({ withSessionAccountContext: vi.fn(unused) }),
        refreshAfterAuthFailure: unused, reportQuotaFailure: unused });
      readAuthorization = async capability => {
        const subject = gateway.requestAuthRegistry.authenticate(capability);
        if (!subject) return 'refused';
        return String((await requestAuth.lookupRequestAuth({ subject, purpose })).headers.authorization);
      };

      // The Home: one stopped Session that ran on the usual account, and the two accounts' sign-ins.
      const ref = { source: 'connected_account' as const, purpose, endpointTemplateId: 'api', agentTargetKey: fixture.agentTargetKey, modelId: 'example' };
      let row = V2SessionRecordSchema.parse({ id: sessionId, seq: 3, createdAt: 1, updatedAt: 1, active: false, activeAt: 1,
        encryptionMode: 'plain', metadataVersion: 1, metadataLayoutVersion: 1, dataEncryptionKey: null, share: null,
        agentState: null, agentStateVersion: 1, metadata: JSON.stringify({ v: 1, agentPresentation: { agentId: fixture.agentId } }),
        ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(SessionOwnerMetadataV1Schema.parse({ v: 1,
          workspace: { flavor: fixture.agentId }, runtime: { modelSelectionIntentV2: { v: 2, updatedAt: 5, ref } },
          connectedServices: { connectedServices: savedAccount(usual), connectedServicesUpdatedAt: 5 } })) });
      const get = vi.spyOn(axios, 'get').mockImplementation(async (rawUrl) => {
        const url = new URL(String(rawUrl));
        if (url.pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
          mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        if (url.pathname === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: row } };
        if (url.pathname !== '/v4/connect/qualified/credential') throw new Error(`Unexpected GET ${url.pathname}`);
        const accountId = [usual, picked].find(id => url.search.includes(id));
        if (!accountId) throw new Error('Unexpected account');
        return { status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: { service, accountId },
          authenticationModeId: 'manual', revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
          configurationRevision: null, metadata: { scopes: [] }, content: { t: 'plain', v: { v: 1, values: { token: accountId } } } }) };
      });
      const patch = vi.spyOn(axios, 'patch').mockImplementation(async (_url, body) => {
        const write = SessionMetadataInactiveModelIntentOwnerPatchV1Schema.parse(body);
        row = { ...row, ownerMetadata: write.ownerMetadata, metadata: write.sharedMetadata.ciphertext, metadataVersion: row.metadataVersion + 1 };
        return { status: 200, data: { success: true, metadataLayoutVersion: 1,
          sharedMetadata: { version: row.metadataVersion }, agentState: { version: 2 } } };
      });

      const accountAuthority = { readCredentials: async () => credentials, connectedAccountsOwner: accounts,
        operationAuthority: gateway.operationAuthority.forPurposeBindingOwner(accounts) };
      const launch = (connectedServices: ConnectedServiceBindingsV2 | null | undefined, restartOn?: string) => prepareProviderLaunch({
        selection: { v: 2, updatedAt: 7, ref: restartOn ? { ...ref, modelId: 'other' } : ref }, backendTarget: { kind: 'agent', identity: { pluginId: 'acme.managed-run', localId: 'agent' } },
        machineId: fixture.machineId, agentId: fixture.agentId, previousBinding: null, connectedServices: connectedServices ?? null, featureEnabled: true,
        resolvePrerequisites: async () => ({ ok: true }), createAuthorizationAttempt: unused,
        managedPurposeContext: { lease: fixture.lease, happyHomeDir: homeDir,
          resolveManagedPurposeBindingIntentSelection: accounts.resolveBindingIntentSelection, purposeBindings: accounts,
          accountAuthority,
          ...(restartOn ? { restartCredentialAdmission: { operationId: 'previous-runner', joinsSavedAccounts: true,
            binding: account(restartOn), requestAuth } } : {}) } });
      /** Starts the Session, sends one message, and returns what the vendor saw and what the start saved. */
      const startAndAsk = async (connectedServices: ConnectedServiceBindingsV2 | null | undefined, restartOn?: string) => {
        const prepared = await launch(connectedServices, restartOn);
        if (!prepared.ok || prepared.kind !== 'managedPurpose') throw new Error(JSON.stringify(prepared));
        const resources = createProviderLaunchResourceScope();
        const redaction = createProviderRedactionLease({ values: [] });
        try {
          const backendTarget = { kind: 'backend' as const, backendId: fixture.agentId };
          const modelSelection = { v: 2 as const, updatedAt: 7, ref: prepared.selection };
          const favourite = restartOn ? { preparedRestartReasoningEffort: 'high' } : {};
          const replacement = await prepareDaemonProviderLaunch({
            options: { directory: homeDir, backendTarget, machineId: fixture.machineId, existingSessionId: sessionId },
            effectiveBackendTarget: backendTarget, catalogAgentId: fixture.agentId, modelSelection, ...favourite,
            profileEnvironmentVariables: {}, daemonSpawnHooks: null, persistedProviderBinding: null,
            normalizedExistingSessionId: sessionId, processEnv: {}, accountSettingsSnapshot: fixture.snapshot,
            providerRuntimeHomeDir: homeDir, resolveProvidersFeatureEnabled: () => true,
            resolveManagedPurposeBindingIntentSelection: unused,
            pluginRuntimeLease: { currentRegistry: fixture.lease.registry, acquire: async () => fixture.lease, release: async () => {} },
            launchResourceScope: resources, preparedManagedPurpose: prepared });
          if (!replacement.ok || !replacement.managedPurpose) throw new Error('Launch unavailable');
          const child = await prepareDaemonSpawnChildEnvironment({ options: replacement.options,
            effectiveModelSelection: modelSelection, terminal: undefined, resolvedAgentId: fixture.agentId,
            profileEnvironmentVariables: {}, daemonSpawnHooks: null, pluginRuntimeRegistry: fixture.lease.registry, processEnv: {},
            connectedServiceAuth: null, connectedServiceMaterializationIdentity: null, providerBindingAttempt: null,
            managedPurpose: replacement.managedPurpose, providerAgentTargetKey: replacement.agentTargetKey,
            providerDiagnosticRedactionLease: redaction, launchResourceScope: resources });
          if (!child.ok) throw new Error(JSON.stringify(child.result));
          const { environment } = await materializeRunnerConnectedAccountForTest({
            child, resources, sessionId, processEnv: {},
            provider: { agentId: fixture.agentId, machineId: fixture.machineId, lease: fixture.lease,
              happyHomeDir: homeDir, purposeBindings: accounts, accountAuthority,
              resolveManagedPurposeBindingIntentSelection: accounts.resolveBindingIntentSelection },
          });
          const startup = createSessionMetadata({ flavor: fixture.agentId, machineId: fixture.machineId, directory: homeDir,
            modelSelectionIntent: modelSelection,
            launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: { ...child.extraEnvForChild } }) });
          const previous = createSessionMetadata({ flavor: fixture.agentId, machineId: fixture.machineId, directory: homeDir,
            modelSelectionIntent: { v: 2, updatedAt: 5, ref },
            launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }) }).metadata;
          const metadata = mergeSessionMetadataForStartup({ current: { ...previous, sessionConfigOptionOverridesV1: {
            v: 1, updatedAt: 6, overrides: { [PROVIDER_REASONING_EFFORT_OPTION_ID]: { updatedAt: 6, value: 'high' } },
          } }, next: startup.metadata, nowMs: 8, modelOverride: modelSelection, mode: 'attach' });
          const open = projectAgentSessionConfigurationFromMetadataSnapshot({ metadata,
            modelSelection: { ...modelSelection.ref, providerConnectionId: null },
            providerModelOptions: prepared.model.modelOptions ?? null,
            model: { value: modelSelection.ref.modelId, updatedAtMs: modelSelection.updatedAt },
            mode: { value: null, updatedAtMs: 0 }, permissionIntent: { value: 'default', updatedAtMs: 0 } });
          const effort = open.options[PROVIDER_REASONING_EFFORT_OPTION_ID]?.value;
          const response = await fetch(`${environment.RUN_PROVIDER_URL}/responses`, { method: 'POST', headers: {
            authorization: `Bearer ${environment.RUN_PROVIDER_TOKEN}`, 'content-type': 'application/json' },
            body: JSON.stringify({ model: open.model.value, reasoning: { effort }, input: 'hello' }) });
          expect(await response.text()).toBe('answered');
          return { paidBy: vendorSaw.at(-1)?.authorization, prompt: vendorSaw.at(-1), saved: parseSessionConnectedServicesBindingsJson(
            child.extraEnvForChild[HAPPIER_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY] ?? null) };
        } finally { await resources.retire(); redaction.close(); }
      };
      /** What a start of the stopped Session reads from its saved record. */
      const readSaved = () => {
        if (row.ownerMetadata?.t !== 'plain') throw new Error('Expected plain Session record');
        const saved = SessionOwnerMetadataV1Schema.parse(row.ownerMetadata.v);
        return resolveSessionRuntimeSnapshot({
          incomingOptions: { directory: homeDir, existingSessionId: sessionId },
          persistedMetadata: { flavor: fixture.agentId, ...saved.runtime, ...saved.connectedServices } }).spawnOptions;
      };
      try {
        expect((await startAndAsk(readSaved().connectedServices)).paidBy).toBe(`Bearer ${usual}`);

        // Picked while running: the restart opens it, and the next cold start finds it saved.
        const restarted = await startAndAsk(savedAccount(usual), picked);
        expect(restarted.prompt).toEqual({ authorization: `Bearer ${picked}`, model: 'other', effort: 'high' });
        expect((await startAndAsk(restarted.saved)).paidBy).toBe(`Bearer ${picked}`);

        // Picked while stopped.
        const pickStopped = (accountId: string) => runWithServerHttpBaseUrl('https://home.example.test', () => setSessionModel({
          credentials, idOrPrefix: sessionId, modelSelection: ref, connectedAccountBinding: account(accountId) }));
        expect(await pickStopped(picked)).toMatchObject({ ok: true, status: 'intent_updated' });
        expect(readSaved().modelSelection).toMatchObject({ ref });
        const woken = await startAndAsk(readSaved().connectedServices);
        expect(woken.paidBy).toBe(`Bearer ${picked}`);
        expect((await startAndAsk(woken.saved)).paidBy).toBe(`Bearer ${picked}`);
        expect(await pickStopped(usual)).toMatchObject({ ok: true });
        expect((await startAndAsk(readSaved().connectedServices)).paidBy).toBe(`Bearer ${usual}`);
      } finally {
        get.mockRestore();
        patch.mockRestore();
        await fixture.cleanup();
        vendor.closeAllConnections();
        await new Promise<void>(resolve => vendor.close(() => resolve()));
      }
    });
  });
});
