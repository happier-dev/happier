import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { deriveMlDsa65PublicKey, signMlDsa65 } from '@happier-dev/protocol/crypto/mlDsa65';
import { createRequesterAccountKeyProofV1, type RequesterAccountKeyProofV1 } from '@happier-dev/protocol/crypto/accountKeyProofCreationV1';
import { AccountSettingsSchema, DEFAULT_PROVIDER_SETTINGS_V1, ProviderConnectionIdSchema,
  ProviderSettingsV1Schema, splitProviderSettingsV1 } from '@happier-dev/protocol';
import { createProviderManagedRuntimeBindingFingerprintV1 } from '@happier-dev/protocol/providers/contributions';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import {
  createProviderBrokerRouteGrantSigningInputV2, providerBrokerAccountKeyProofRequestV2, PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER,
  type SignedProviderBrokerRouteGrantV2,
} from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH } from '@/providers/broker/providerBrokerPrivateProtocol';
import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { createSharedGatewayRegistryTestkit } from '@/plugins/runtime/sharedGatewayRegistry.testkit';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { createManagedProviderExplicitStartCustody } from '@/providers/connections/publicManagedRuntimeStart';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createAccountConnectionBrokerSourceOpen } from './accountConnectionSource';
import { projectProviderBrokerApplication } from './applicationProjection';
import { startDaemonProviderBrokerRuntime } from './daemonProviderBrokerRuntime';
import { admitProviderBrokerTestStream, requestThroughApplicationTarget } from './providerBroker.testkit';
import { plainShareAdmission } from './teamCredentialShareAdmission.testkit';
import { createTeamCredentialBrokerSourceOwner } from './teamCredentialBrokerSourceOwner';

it.each(['own gateway', 'unobserved catalog', 'observed empty catalog', 'catalog refusal'] as const)('personal source projection: %s', async scenario => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-account-source-'));
  const fixture = createSharedGatewayRegistryTestkit({ directory,
    resolveAccountTarget: async (target, signal) => {
      signal.throwIfAborted();
      if (target.kind !== 'account') throw new Error('Expected exact account metadata request');
      return { account: target.account, displayName: 'Upstream account' };
    } });
  const accesses: NonNullable<Awaited<ReturnType<ReturnType<typeof createAccountConnectionBrokerSourceOpen>>>>[] = [];
  try {
    await fixture.install(fixture.pluginId, '1.0.0', true);
    const lease = await fixture.controller.acquireRuntimeRegistry({ resolveRuntimeRegistry: () => fixture.createRegistry(new Set()) });
    const contributes = lease.registry.contributes;
    if (!contributes.providersByContributionKey) throw new Error('Missing committed Provider projection');
    const registry = { ...contributes, providersByContributionKey: contributes.providersByContributionKey };
    await lease.release();
    const connectionId = ProviderConnectionIdSchema.parse('pc_shared');
    const initial = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1, connections: [{ v: 1, id: connectionId,
      source: { kind: 'contribution', contributionKey: `${fixture.pluginId}/gateway` }, deployment: { kind: 'managedLocal' },
      gatewayPlacement: { kind: 'machine', machineId: 'machine' }, purposeBindingDefaults: { upstream: fixture.purposeBindings.bindings[0]!.target },
      role: 'default', displayName: 'Gateway', displayNameMode: 'automatic', revision: 1, createdAt: 1, updatedAt: 1 }] });
    const resolved = resolveProviderConnectionForMachine({ connectionId, machineId: 'machine', providerSettings: initial,
      registry, dnsEvidenceByEndpointUrl: new Map() });
    if (resolved.status !== 'resolved' || resolved.record.deployment.kind !== 'managedLocal') throw new Error('Expected managed source');
    const settings = ProviderSettingsV1Schema.parse({ ...initial, machineGrants: [{ v: 1, connectionId, machineId: 'machine',
      connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint, endpointSetFingerprint: resolved.record.endpointSetFingerprint, confirmedAt: 1 }] });
    const enabled = resolveProviderConnectionForMachine({ connectionId, machineId: 'machine', providerSettings: settings,
      registry, dnsEvidenceByEndpointUrl: new Map() });
    expect(enabled).toMatchObject({ status: 'resolved', record: { authorization: { authorized: true } } });
    const application = projectProviderBrokerApplication({ connection: resolved.record,
      agentTargetKey: 'agent:happier.agent.claude/claude', protocol: 'openai-responses' });
    if (!application) throw new Error('Expected declared own-source application');
    const { catalog, defaults } = splitProviderSettingsV1(settings);
    let snapshot: ActiveAccountSettingsSnapshot = { source: 'cache', scopeKey: resolveAccountSettingsScopeKey({ token: 'account' }),
      settings: AccountSettingsSchema.parse({ providerDefaultModelSelectionsByAgentTargetKeyV1: defaults }), settingsVersion: 1,
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog }, loadedAtMs: 1, settingsSecretsReadKeys: [] };
    const authority: SignedProviderBrokerRouteGrantV2 = { payload: { v: 2, grantId: 'grant', aud: 'happier-provider-broker-route-v2',
      issuedAt: 1, expiresAt: 2, homeId: 'home', accountId: 'account', initiatorTokenEpoch: 0,
      source: { kind: 'account_connection', connectionId, expectedConnectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint,
        expectedManagedRuntimeBindingFingerprint: createProviderManagedRuntimeBindingFingerprintV1({
          implementationIdentity: fixture.identity, managedRuntime: resolved.record.deployment.managedRuntime, purposeBindings: fixture.purposeBindings }) },
      initiator: { accountId: 'account', machineId: 'worker', endpointId: 'a'.repeat(64) },
      target: { custodianAccountId: 'account', machineId: 'machine', endpointId: 'b'.repeat(64) },
      consumer: { kind: 'execution_run', executionRunId: 'run-positive' }, executionRunOccurrenceId: 'occurrence-positive', application },
      signature: { alg: 'ml-dsa-65', keyId: 'key', valueBase64Url: Buffer.alloc(3309).toString('base64url') } };
    let projectionKind: 'own' | 'unauthorized' | 'foreign' | 'failed' = 'own';
    let projectionReads = 0;
    let consumerAdmissions = 0;
    let consumerAdmitted = true;
    const custody = createManagedProviderExplicitStartCustody({ machineId: 'machine', happyHomeDir: fixture.happyHomeDir, controller: fixture.controller });
    const open = createAccountConnectionBrokerSourceOpen({ homeId: 'home', accountId: 'account', machineId: 'machine',
      expectedAccountSettingsScopeKey: snapshot.scopeKey!,
      custody,
      withRegistry: async read => await read(registry), getAccountSettingsSnapshot: () => snapshot,
      resolveBindingIntent: fixture.purposeBindingOwner.resolveBindingIntent,
      // Home admission is the network boundary; source custody and wakes stay real.
      admitConsumer: async () => { consumerAdmissions++; return consumerAdmitted; },
      // Genuine Machine RPC response boundary; private source, purpose and
      // operation admission plus OS gateway supervision execute for real.
      projectModels: async () => { projectionReads++; return projectionKind === 'failed' ? { status: 'error', error: createProviderErrorV1('provider_endpoint_rate_limited') }
        : DaemonProviderModelProjectionResponseV1Schema.parse({ status: 'success', agentTargetKey: application.agentTargetKey,
        groups: [{ connectionId, providerName: 'Gateway', connectionName: 'Gateway', connectionRole: 'default', connectionDisplayNameMode: 'automatic',
          connectionRevision: 1, sourceAuthority: { provider: { identity: projectionKind === 'foreign'
            ? { pluginId: 'acme.foreign', localId: 'gateway' } : fixture.identity, definitionRevision: 1 },
            connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint },
          authorization: projectionKind === 'unauthorized' ? { authorized: false,
            error: createProviderErrorV1('provider_not_enabled_on_machine', { connectionId, machineId: 'machine' }) } : { authorized: true },
          modelLoadAction: 'descriptor_absent', manualModelPolicy: 'allowed', supportsFreeformModelIds: false, suppressedConnectedServiceIds: [],
          ...(scenario === 'unobserved catalog' || scenario === 'observed empty catalog' ? {
            catalogObserved: scenario === 'observed empty catalog', rows: [],
          } : { rows: [{ ref: { agentTargetKey: application.agentTargetKey, providerConnectionId: connectionId, modelId: 'example' },
            descriptor: { id: 'example', name: 'Example' }, application, sources: { manual: false, static: true, probe: false }, confidence: 'verified_static',
            compatibility: { result: { status: 'verified', selectedProtocol: application.protocol,
              evidence: { sourceUrls: ['https://example.test'], verifiedAt: '2026-10-09' } }, compatibilityFingerprint: 'compatibility:v1:fixture', confirmed: false },
            endpointHealth: 'not_checked', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible' }] }) }] }); } });
    if (scenario === 'own gateway') {
      const homeKey = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(101)), secretKey: new Uint8Array(32).fill(101) };
      const trustRoots = [{ keyId: 'key', publicKey: Buffer.from(homeKey.publicKey).toString('base64url') }];
      const signed = { ...authority, signature: { ...authority.signature,
        valueBase64Url: Buffer.from(signMlDsa65(
          Buffer.from(createProviderBrokerRouteGrantSigningInputV2(authority.payload)), homeKey.secretKey,
        )).toString('base64url') } };
      let mode: 'plain' | 'e2ee' = 'e2ee';
      const accountKeys = { contentKey: new Uint8Array(32).fill(17) };
      const accountConnection = { homeId: 'home', accountId: 'account', open, retire: async () => {},
        readAccountMode: async () => mode, readAccountProofKeys: async () => accountKeys };
      const runtime = await startDaemonProviderBrokerRuntime({ machineId: 'machine', accountConnection,
        shareAdmission: plainShareAdmission(), resolveTrustRoots: () => trustRoots,
        nowMs: () => 1, createRequestId: () => 'request', resolveRequestPolicy: async () => null,
        admitRequest: async () => ({ ok: false, reasonCode: 'resource_unavailable' }),
        authorizeModelCatalog: async () => ({ ok: false, reasonCode: 'resource_unavailable' }),
        sourceOwner: createTeamCredentialBrokerSourceOwner({ machineId: 'machine', custody: { retire: async () => false },
          selectConnectedServicesSourceMember: async () => null, openConnectedServicesSource: async () => null,
          openProviderConnectionSource: async () => null }),
      });
      const metadata = async (accountKeyProof?: RequesterAccountKeyProofV1) => {
        const target = await admitProviderBrokerTestStream(runtime, { v: 2, kind: 'provider_broker', authority: signed,
          ...(accountKeyProof ? { accountKeyProof } : {}) }, trustRoots, 1);
        return await requestThroughApplicationTarget({ ...target, method: 'GET', path: PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH });
      };
      try {
        consumerAdmitted = false;
        expect(await metadata()).toContain(`${PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER}: resource_forbidden`);
        const request = providerBrokerAccountKeyProofRequestV2(signed.payload);
        const otherEndpoint = { ...request, initiator: { ...request.initiator, endpointId: 'd'.repeat(64) } };
        expect(await metadata(createRequesterAccountKeyProofV1(otherEndpoint, accountKeys))).toContain(
          `${PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER}: resource_forbidden`);
        expect(consumerAdmissions).toBe(0);
        consumerAdmitted = true;
        expect(await metadata(createRequesterAccountKeyProofV1(request, accountKeys))).toContain('HTTP/1.1 204');
        mode = 'plain';
        expect(await metadata()).toContain('HTTP/1.1 204');
      } finally {
        await runtime.close();
      }
      consumerAdmissions = 0;
      projectionReads = 0;
    }
    const signal = new AbortController().signal;
    if (scenario === 'catalog refusal') {
      projectionKind = 'failed';
      consumerAdmitted = false;
      await expect(open({ authority, signal })).resolves.toBeNull();
      expect(projectionReads).toBe(0);
      expect(consumerAdmissions).toBe(1);
      consumerAdmitted = true;
      await expect(open({ authority, signal })).rejects.toMatchObject({ failure: { reasonCode: 'provider_endpoint_rate_limited' } });
      expect(projectionReads).toBe(1);
      expect(consumerAdmissions).toBe(2);
      return;
    }
    const positive = await open({ authority, signal });
    if (positive) accesses.push(positive);
    if (scenario === 'observed empty catalog') {
      expect(positive).toBeNull();
      return;
    }
    expect(projectionReads, 'own source must reach the Machine model projection boundary').toBe(1);
    expect(positive).not.toBeNull();
    if (!positive) throw new Error('Expected real acquired gateway');
    expect(Number(await readFile(join(directory, 'gateway-started'), 'utf8'))).toBeGreaterThan(0);
    expect(consumerAdmissions).toBe(1);
    expect(await positive.revalidate(signal)).toBe(true);
    expect(await positive.revalidate(signal)).toBe(true);
    expect(consumerAdmissions).toBe(3);
    expect(projectionReads).toBe(1);
    for (const denied of ['unauthorized', 'foreign'] as const) {
      projectionKind = denied;
      const deniedAccess = await open({ authority: { ...authority, payload: { ...authority.payload,
        consumer: { kind: 'execution_run', executionRunId: `run-${denied}` }, executionRunOccurrenceId: `occurrence-${denied}` } }, signal });
      if (deniedAccess) accesses.push(deniedAccess);
      expect(deniedAccess).toBeNull();
    }
    projectionKind = 'own';
    snapshot = { ...snapshot, scopeKey: resolveAccountSettingsScopeKey({ token: 'different-account' }) };
    const changedAccount = await open({ authority: { ...authority, payload: { ...authority.payload,
      consumer: { kind: 'execution_run', executionRunId: 'run-other-account' }, executionRunOccurrenceId: 'occurrence-other-account' } }, signal });
    if (changedAccount) accesses.push(changedAccount);
    expect(changedAccount).toBeNull();
    expect(await positive.revalidate(signal)).toBe(false);
    snapshot = { ...snapshot, scopeKey: resolveAccountSettingsScopeKey({ token: 'account' }) };
    expect(await positive.revalidate(signal)).toBe(true);
    // Missing Home liveness refuses the request. The source handle owns its lifetime.
    consumerAdmitted = false;
    expect(await positive.revalidate(signal)).toBe(false);
    await positive.retire();
    const admissionsAfterWithdrawal = consumerAdmissions;
    consumerAdmitted = true;
    expect(await positive.revalidate(signal)).toBe(false);
    expect(await positive.revalidate(signal)).toBe(false);
    expect(consumerAdmissions).toBe(admissionsAfterWithdrawal);
  } finally {
    for (const access of accesses) { await access.retire(); await access.cleanup(); }
    await fixture.controller.shutdown(); fixture.disposeCredentialBoundary();
    await rm(directory, { recursive: true, force: true });
  }
});
