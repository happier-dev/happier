import { describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { computeMachineInstallationKeyFingerprintV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { applyEnvironmentSecretBindingsPatchV1, DeploymentBindingsPatchV1Schema } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { randomUUID } from 'node:crypto';
import { requireLiveDeploymentEnvironmentForHost } from '../readEnvironmentForHost';
import { createEnvironmentTelemetrySetForHost } from './setForHost';
import { accountSettingsParse } from '@happier-dev/protocol';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createSavedSecretsCliHttpFixture } from '@/cli/actions/adapters/savedSecretsCliHttpFixture';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import type { MachinePublishedMetadataV1 } from '@happier-dev/protocol/machines/machinePublishedContentV1';

const collectorRoleMetadata: Pick<MachinePublishedMetadataV1, 'rolesV1' | 'installationPublicKey'> = {
  rolesV1: { active: ['happier.telemetry/telemetry'] },
};
const rowKey = tweetnacl.sign.keyPair().publicKey;
const contentKey = tweetnacl.sign.keyPair().publicKey;
const selectedDomain = { domainId: 'collector-domain', environmentId: 'collector-environment', targetLinkId: 'collector-target' };
const collectorApp = { environmentId: selectedDomain.environmentId, targetLinkId: selectedDomain.targetLinkId,
  deploymentId: 'collector-deployment', controller: { machineId: 'collector-host', installationId: 'collector-installation' } };
const documentRef = { contentArtifactId: 'collector-domain-content', contentHeaderVersion: 1, contentBodyVersion: 1 };
const origin = { placement: { serverId: 'home', accountId: 'owner', ...selectedDomain, ...collectorApp.controller,
  actionOperationId: 'domain-operation', requestId: 'domain-request', nativeServer: 'private' },
  content: documentRef, desired: true, listener: 'privateOrigin' as const,
  telemetryCollector: { machineId: 'collector', deploymentId: collectorApp.deploymentId } };

// The host ports are the Home read and Machine content decode boundary; the writer and its
// reviewed-child payload stay real. The collector already has a secret, so nothing else is written.
function run(
  machine: Readonly<{
    encryptionMode: 'plain' | 'e2ee';
    metadataKey?: Uint8Array;
  }>,
  extraBindings: readonly ReturnType<typeof createDeploymentVariableBindingV1>[] = [],
  platform?: {
    targetKind?: 'cloudflare-workers'; move?: true; off?: true; confirm?: true;
    selected?: true;
    publiclyServed?: true;
    incumbentSecretRef?: string;
    incumbent?: {
      bindings: ReturnType<typeof applyEnvironmentSecretBindingsPatchV1>;
    };
    childInvoke?: (request: { input: unknown }) => Promise<unknown>;
    rotateOn?: Pick<Parameters<typeof createEnvironmentTelemetrySetForHost>[0], 'credentials' | 'serverHttpBaseUrl' | 'savedSecretOperationContext'>;
  },
  destination?: unknown,
) {
  const selectedMachineId = platform?.move ? 'replacement-collector' : 'collector';
  const detail = createDeploymentEnvironmentDetailV1();
  detail.environment.telemetryMachineId = 'collector';
  if (platform) {
    detail.environment.runtimeTargetLinkId = 'platform-link';
    detail.targetLinks = [{ targetLink: createDeploymentTargetLinkHeaderV1({ id: 'platform-link',
      environmentId: detail.environment.id, targetKind: platform.targetKind ?? 'vercel', machines: [], members: [],
      source: { kind: 'plugin', contribution: { pluginId: platform.targetKind ? 'happier.deploy.cloudflare' : 'happier.deploy.vercel', localId: platform.targetKind ? 'workers' : 'runtime' } } }) }];
  }
  const content = DeploymentEnvironmentContentV1Schema.parse({
    ...detail.content,
    ...(platform?.incumbent ? { telemetryCollector: { machineId: 'collector',
      installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(rowKey) } } : {}),
    bindings: platform?.incumbent?.bindings ?? [
      {
        ...createDeploymentVariableBindingV1({
          phase: 'runtime',
          name: 'OTEL_EXPORTER_OTLP_HEADERS',
          source: {
            kind: 'secret',
            ref: platform?.incumbentSecretRef ?? 'happier:shared-secret:v1:resource-id',
            resourceRevision: 37,
          },
        }),
        managedBy: 'telemetry',
        valueFormat: 'otelAuthorizationHeader',
      },
      ...extraBindings,
    ],
  });
  const invoked: unknown[] = [];
  const domainReads: string[] = [];
  const set = createEnvironmentTelemetrySetForHost({
    credentials: {
      token: 't',
      encryption: null,
      credentialProvenance: 'stored_session',
    } as never,
    serverId: 'home',
    serverHttpBaseUrl: 'https://home.test',
    ...platform?.rotateOn,
    readEnvironment: async () => ({
      environment: requireLiveDeploymentEnvironmentForHost(detail.environment),
      content,
      targetLinks: detail.targetLinks.map((link) => link.targetLink),
    }),
    readProject: async () => ({ name: 'Project' }),
    readMachine: async () => ({
      encryptionMode: machine.encryptionMode,
      ...(platform ? { deploymentApp: collectorApp } : {}),
      installationPublicKey: Buffer.from(rowKey).toString('base64'),
      metadata: {
        rolesV1: { active: ['happier.telemetry/telemetry'] },
        ...(machine.metadataKey
          ? {
              installationPublicKey: Buffer.from(machine.metadataKey).toString(
                'base64url',
              ),
            }
          : {}),
      },
    }),
    ...(platform ? { publicCollectorDomain: {
      async get({ domainId, environmentId }: Pick<typeof selectedDomain, 'domainId' | 'environmentId'>) {
        domainReads.push(domainId);
        expect({ domainId, environmentId }).toEqual({ domainId: selectedDomain.domainId, environmentId: selectedDomain.environmentId });
        const privateOrigin = { ...origin, telemetryCollector: { ...origin.telemetryCollector, machineId: selectedMachineId } };
        const placements = platform.publiclyServed
          ? [privateOrigin, { ...privateOrigin, listener: 'public', placement: { ...origin.placement, nativeServer: 'https' } }] : [privateOrigin];
        const domain = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: domainId, environmentId, targetLinkId: selectedDomain.targetLinkId,
          state: 'active', revision: 1, ...documentRef, createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1, placements });
        return { ok: true as const, environmentId, domain, revision: domain.revision };
      },
      async open(artifactId: string) {
        expect(artifactId).toBe(documentRef.contentArtifactId);
        return { artifactId, header: { kind: 'deployment-domain.v1' as const, title: 'Collector' },
          body: JSON.stringify({ hostname: platform.move ? 'replacement.example.test' : 'collector.example.test', target: { kind: 'telemetry' } }),
          revision: { headerVersion: 1, bodyVersion: 1 } };
      },
    } } : {}),
  });
  const context = {
    hostReviewedChild: {
      invoke: async (request: { input: unknown }) => {
        invoked.push(request.input);
        if (platform?.childInvoke) return platform.childInvoke(request);
        return {
          ok: true,
          result: {
            ok: true,
            environmentId: detail.environment.id,
            revision: detail.environment.revision + 1,
            ...(destination === undefined ? {} : { providerVariables: {
              v: 1, persisted: true, variables: [], failures: [], telemetryDestination: destination,
            } }),
          },
        };
      },
    },
  } as unknown as ActionExecutorContext; // Only the reviewed-child port is read on this path.
  const result = set(
    {
      serverId: 'home',
      environmentId: detail.environment.id,
      expectedRevision: detail.environment.revision,
      ...(platform?.rotateOn ? { rotate: true as const } : { collector: platform?.off ? null : { machineId: selectedMachineId } }),
      ...(platform?.confirm ? { confirmDelete: true as const } : {}),
      ...(platform?.selected ? { publicCollectorDomain: selectedDomain } : {}),
    },
    context,
  );
  return { result, invoked, domainReads, revision: detail.environment.revision };
}
const pinOf = (key: Uint8Array) => ({
  machineId: 'collector',
  installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(key),
});

describe('telemetry collector pin source', () => {
  it('pins the key the collector publishes in its E2EE content, not the Home row key', async () => {
    const { result, invoked } = run({
      encryptionMode: 'e2ee',
      metadataKey: contentKey,
    });
    await expect(result).resolves.toMatchObject({ ok: true });
    expect(invoked).toEqual([
      expect.objectContaining({ telemetryCollector: pinOf(contentKey) }),
    ]);
  });

  it('refuses an E2EE collector whose content publishes no key, writing nothing', async () => {
    const { result, invoked } = run({ encryptionMode: 'e2ee' });
    await expect(result).resolves.toMatchObject({
      ok: false,
      errorCode: 'installation_key_unbound',
      details: { machineId: 'collector', recovery: 'restart_daemon' },
    });
    expect(invoked).toEqual([]);
  });

  it('keeps the Home row key for plain collector content', async () => {
    const { result, invoked } = run({
      encryptionMode: 'plain',
      metadataKey: contentKey,
    });
    await expect(result).resolves.toMatchObject({ ok: true });
    expect(invoked).toEqual([
      expect.objectContaining({ telemetryCollector: pinOf(rowKey) }),
    ]);
  });
});

it('keeps a deliberate Environment sampler while updating the collector bindings', async () => {
  const sampler = createDeploymentVariableBindingV1({
    phase: 'runtime', name: 'OTEL_TRACES_SAMPLER',
    source: { kind: 'value', value: 'parentbased_traceidratio' },
  });
  const { result, invoked } = run({ encryptionMode: 'plain' }, [{ ...sampler, managedBy: 'telemetry' }]);
  await expect(result).resolves.toMatchObject({ ok: true });
  expect(invoked).toEqual([expect.objectContaining({ remove: [] })]);
});

describe('Vercel collector exporter', () => {
  it('projects the exact public Domain through the reviewed bindings child', async () => {
    const { result, invoked } = run({ encryptionMode: 'plain' }, [], { selected: true, publiclyServed: true });
    await expect(result).resolves.toMatchObject({ ok: true });
    expect(invoked).toEqual([expect.objectContaining({ set: expect.arrayContaining([
      expect.objectContaining({ name: 'OTEL_EXPORTER_OTLP_ENDPOINT', managedBy: 'telemetry',
        source: { kind: 'value', value: 'https://collector.example.test/' } }),
      expect.objectContaining({ name: 'OTEL_EXPORTER_OTLP_HEADERS', valueFormat: 'otelAuthorizationHeader',
        source: expect.objectContaining({ kind: 'secret' }) }),
    ]) })]);
  });

  it('rotates the existing collector token while keeping its chosen endpoint', async () => {
    const fixture = await createSavedSecretsCliHttpFixture();
    try {
      const credentials = await fixture.deps.readCredentialsFn?.();
      if (!credentials) throw new Error('Missing fixture credentials');
      const endpoint = { ...createDeploymentVariableBindingV1({
        phase: 'runtime', name: 'OTEL_EXPORTER_OTLP_ENDPOINT',
        source: { kind: 'value', value: 'https://collector.example.test/' },
      }), managedBy: 'telemetry' as const };
      const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({
        credentials, serverHttpBaseUrl: fixture.origin, isCurrent: async () => true,
        snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 7, loadedAtMs: 1,
          scopeKey: fixture.inHome(() => resolveAccountSettingsScopeKey(credentials)), settingsSecretsReadKeys: [] },
      });
      const { result, invoked, domainReads } = fixture.inHome(() => run({ encryptionMode: 'plain' }, [endpoint], {
        rotateOn: { credentials, serverHttpBaseUrl: fixture.origin, savedSecretOperationContext },
      }));
      const outcome = await result;
      expect('errorCode' in outcome ? outcome.errorCode : outcome.ok).toBe(true);
      expect(domainReads).toEqual([]);
      expect(fixture.writes).toHaveLength(1);
      const createdResourceId = String(fixture.writes[0]!.resourceId);
      expect(createdResourceId).not.toBe('resource-id');
      expect(invoked).toEqual([expect.objectContaining({ set: expect.arrayContaining([
        expect.objectContaining({ name: endpoint.name, source: endpoint.source }),
        expect.objectContaining({ name: 'OTEL_EXPORTER_OTLP_HEADERS',
          source: { kind: 'secret', ref: `happier:shared-secret:v1:${createdResourceId}`, resourceRevision: 1 } }),
      ]) })]);
    } finally { await fixture.close(); }
  });

  it('does not mutate the incumbent secret and deletes the unused rotated secret when bindings.set fails, allowing clean retry at the same expectedRevision', async () => {
    const fixture = await createSavedSecretsCliHttpFixture();
    try {
      const credentials = await fixture.deps.readCredentialsFn?.();
      if (!credentials) throw new Error('Missing fixture credentials');
      const endpoint = { ...createDeploymentVariableBindingV1({
        phase: 'runtime', name: 'OTEL_EXPORTER_OTLP_ENDPOINT',
        source: { kind: 'value', value: 'https://collector.example.test/' },
      }), managedBy: 'telemetry' as const };
      const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({
        credentials, serverHttpBaseUrl: fixture.origin, isCurrent: async () => true,
        snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 7, loadedAtMs: 1,
          scopeKey: fixture.inHome(() => resolveAccountSettingsScopeKey(credentials)), settingsSecretsReadKeys: [] },
      });
      const first = fixture.inHome(() => run({ encryptionMode: 'plain' }, [endpoint], {
        rotateOn: { credentials, serverHttpBaseUrl: fixture.origin, savedSecretOperationContext },
        childInvoke: async () => ({ ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' }),
      }));
      await expect(first.result).resolves.toMatchObject({ ok: false, errorCode: 'deployment_conflict' });
      expect(fixture.writes.some(write => write.resourceId === 'resource-id')).toBe(false);
      expect(fixture.writes).toHaveLength(2);
      const firstCreatedResourceId = String(fixture.writes[0]!.resourceId);
      expect(firstCreatedResourceId).not.toBe('resource-id');
      expect(fixture.writes[1]).toMatchObject({
        resourceId: firstCreatedResourceId,
        expectedRevision: 1,
        onlyIfUnshared: true,
      });

      const retry = fixture.inHome(() => run({ encryptionMode: 'plain' }, [endpoint], {
        rotateOn: { credentials, serverHttpBaseUrl: fixture.origin, savedSecretOperationContext },
      }));
      const retryOutcome = await retry.result;
      expect('errorCode' in retryOutcome ? retryOutcome.errorCode : retryOutcome.ok).toBe(true);
      expect(fixture.writes.some(write => write.resourceId === 'resource-id')).toBe(false);
      const retryResourceId = String(fixture.writes.at(-1)!.resourceId);
      expect(retryResourceId).not.toBe('resource-id');
      expect(retryResourceId).not.toBe(firstCreatedResourceId);
      expect(retry.invoked).toEqual([expect.objectContaining({ set: expect.arrayContaining([
        expect.objectContaining({ name: 'OTEL_EXPORTER_OTLP_HEADERS',
          source: { kind: 'secret', ref: `happier:shared-secret:v1:${retryResourceId}`, resourceRevision: 1 } }),
      ]) })]);
    } finally { await fixture.close(); }
  });

  it('preserves the typed bind failure and reports cleanupFailure beside it when deleting the unused rotated secret fails', async () => {
    const fixture = await createSavedSecretsCliHttpFixture();
    try {
      const credentials = await fixture.deps.readCredentialsFn?.();
      if (!credentials) throw new Error('Missing fixture credentials');
      const endpoint = { ...createDeploymentVariableBindingV1({
        phase: 'runtime', name: 'OTEL_EXPORTER_OTLP_ENDPOINT',
        source: { kind: 'value', value: 'https://collector.example.test/' },
      }), managedBy: 'telemetry' as const };
      const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({
        credentials, serverHttpBaseUrl: fixture.origin, isCurrent: async () => true,
        snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 7, loadedAtMs: 1,
          scopeKey: fixture.inHome(() => resolveAccountSettingsScopeKey(credentials)), settingsSecretsReadKeys: [] },
      });
      const failed = fixture.inHome(() => run({ encryptionMode: 'plain' }, [endpoint], {
        rotateOn: { credentials, serverHttpBaseUrl: fixture.origin, savedSecretOperationContext },
        childInvoke: async () => {
          await fixture.close();
          return { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' };
        },
      }));
      await expect(failed.result).resolves.toMatchObject({
        ok: false,
        errorCode: 'deployment_conflict',
        error: 'deployment_conflict',
        details: {
          cleanupFailure: {
            errorCode: expect.any(String),
            error: expect.any(String),
          },
        },
      });
    } finally { await fixture.close().catch(() => undefined); }
  });

  it('allows a second Environment manager to rotate without custody of the first manager private Saved Secret', async () => {
    const fixture = await createSavedSecretsCliHttpFixture();
    try {
      const credentials = await fixture.deps.readCredentialsFn?.();
      if (!credentials) throw new Error('Missing fixture credentials');
      const endpoint = { ...createDeploymentVariableBindingV1({
        phase: 'runtime', name: 'OTEL_EXPORTER_OTLP_ENDPOINT',
        source: { kind: 'value', value: 'https://collector.example.test/' },
      }), managedBy: 'telemetry' as const };
      const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({
        credentials, serverHttpBaseUrl: fixture.origin, isCurrent: async () => true,
        snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 7, loadedAtMs: 1,
          scopeKey: fixture.inHome(() => resolveAccountSettingsScopeKey(credentials)), settingsSecretsReadKeys: [] },
      });
      const secondManager = fixture.inHome(() => run({ encryptionMode: 'plain' }, [endpoint], {
        incumbentSecretRef: 'happier:shared-secret:v1:first-manager-private-secret',
        rotateOn: { credentials, serverHttpBaseUrl: fixture.origin, savedSecretOperationContext },
      }));
      const outcome = await secondManager.result;
      expect('errorCode' in outcome ? outcome.errorCode : outcome.ok).toBe(true);
      expect(fixture.writes).toHaveLength(1);
      const createdResourceId = String(fixture.writes[0]!.resourceId);
      expect(createdResourceId).not.toBe('first-manager-private-secret');
      expect(secondManager.invoked).toEqual([expect.objectContaining({ set: expect.arrayContaining([
        expect.objectContaining({ name: 'OTEL_EXPORTER_OTLP_HEADERS',
          source: { kind: 'secret', ref: `happier:shared-secret:v1:${createdResourceId}`, resourceRevision: 1 } }),
      ]) })]);
    } finally { await fixture.close(); }
  });

  it('requires a person-selected Domain and rejects a private-only Domain before writing', async () => {
    const missing = run({ encryptionMode: 'plain' }, [], {});
    await expect(missing.result).resolves.toMatchObject({ ok: false, errorCode: 'collector_public_domain_required' });
    expect(missing.invoked).toEqual([]);
    const privateOnly = run({ encryptionMode: 'plain' }, [], { selected: true });
    await expect(privateOnly.result).resolves.toMatchObject({ ok: false, errorCode: 'collector_route_unavailable',
      details: { state: 'private_only' } });
    expect(privateOnly.invoked).toEqual([]);
  });

  it('preserves the typed provider refusal and saved revision when Vercel rejects the exporter pair, then repairs on equal-On retry until acknowledged', async () => {
    const detail = createDeploymentEnvironmentDetailV1();
    detail.environment.owner = { kind: 'account', accountId: 'owner' };
    detail.environment.telemetryMachineId = 'collector';
    detail.environment.runtimeTargetLinkId = 'platform-link';
    const targetLink = createDeploymentTargetLinkHeaderV1({
      id: 'platform-link',
      environmentId: detail.environment.id,
      targetKind: 'vercel',
      machines: [],
      members: [],
      source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'runtime' } },
    });
    const endpointBinding = {
      ...createDeploymentVariableBindingV1({
        phase: 'runtime', name: 'OTEL_EXPORTER_OTLP_ENDPOINT', source: { kind: 'value', value: 'https://collector.example.test/' },
      }),
      managedBy: 'telemetry' as const,
    };
    const headerBinding = {
      ...createDeploymentVariableBindingV1({
        phase: 'runtime', name: 'OTEL_EXPORTER_OTLP_HEADERS',
        source: { kind: 'secret', ref: 'happier:shared-secret:v1:resource-id', resourceRevision: 37 },
      }),
      managedBy: 'telemetry' as const,
      valueFormat: 'otelAuthorizationHeader' as const,
    };
    let currentBindings: ReturnType<typeof applyEnvironmentSecretBindingsPatchV1> = [headerBinding];
    let currentPin: { machineId: string; installationKeyFingerprint: string } | undefined;
    let ownedVariables: Array<{ key: string; providerId: string; desiredRevision: number }> = [];
    let rejectProvider = true;
    const invoked: unknown[] = [];
    const set = createEnvironmentTelemetrySetForHost({
      credentials: { token: 't', encryption: null, credentialProvenance: 'stored_session' } as never,
      serverId: 'home',
      serverHttpBaseUrl: 'https://home.test',
      readEnvironment: async () => ({
        environment: requireLiveDeploymentEnvironmentForHost(detail.environment),
        content: DeploymentEnvironmentContentV1Schema.parse({
          ...detail.content,
          ...(currentPin ? { telemetryCollector: currentPin } : {}),
          bindings: currentBindings,
        }),
        targetLinks: [targetLink],
      }),
      readRuntimeTargetLinkContent: async link => {
        expect(link.id).toBe('platform-link');
        return { ownedVariables };
      },
      readProject: async () => ({ name: 'Project' }),
      readMachine: async () => ({
        encryptionMode: 'plain',
        deploymentApp: collectorApp,
        installationPublicKey: Buffer.from(rowKey).toString('base64'),
        metadata: collectorRoleMetadata,
      }),
      publicCollectorDomain: {
        async get({ domainId, environmentId }) {
          const privateOrigin = { ...origin, telemetryCollector: { ...origin.telemetryCollector, machineId: 'collector' } };
          const domain = DeploymentDomainHeaderV1Schema.parse({
            v: 1, id: domainId, environmentId, targetLinkId: selectedDomain.targetLinkId,
            state: 'active', revision: 1, ...documentRef, createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1,
            placements: [privateOrigin, { ...privateOrigin, listener: 'public', placement: { ...origin.placement, nativeServer: 'https' } }],
          });
          return { ok: true as const, environmentId, domain, revision: domain.revision };
        },
        async open(artifactId) {
          return {
            artifactId, header: { kind: 'deployment-domain.v1' as const, title: 'Collector' },
            body: JSON.stringify({ hostname: 'collector.example.test', target: { kind: 'telemetry' } }),
            revision: { headerVersion: 1, bodyVersion: 1 },
          };
        },
      },
    });
    const context = {
      hostReviewedChild: {
        invoke: async (call: { input: { expectedRevision: number; set: unknown[]; telemetryCollector?: typeof currentPin } }) => {
          invoked.push(call.input);
          const nextRevision = call.input.expectedRevision + 1;
          const patch = DeploymentBindingsPatchV1Schema.parse({ set: call.input.set, remove: [] });
          currentBindings = applyEnvironmentSecretBindingsPatchV1([], patch, randomUUID);
          if (call.input.telemetryCollector) currentPin = call.input.telemetryCollector;
          detail.environment.revision = nextRevision;
          if (rejectProvider) {
            ownedVariables = [];
            return {
              ok: true,
              result: {
                ok: true,
                environmentId: detail.environment.id,
                revision: nextRevision,
                providerVariables: {
                  v: 1,
                  persisted: true,
                  variables: [],
                  failures: [
                    { key: 'OTEL_EXPORTER_OTLP_ENDPOINT', code: 'provider_request_failed' },
                    { key: 'OTEL_EXPORTER_OTLP_HEADERS', code: 'provider_request_failed' },
                  ],
                },
              },
            };
          }
          ownedVariables = [
            'OTEL_EXPORTER_OTLP_ENDPOINT', 'OTEL_EXPORTER_OTLP_PROTOCOL', 'OTEL_EXPORTER_OTLP_HEADERS',
            'OTEL_SERVICE_NAME', 'OTEL_RESOURCE_ATTRIBUTES', 'OTEL_METRICS_EXPORTER',
          ].map(key => ({ key, providerId: `provider-${key}`, desiredRevision: nextRevision }));
          return {
            ok: true,
            result: {
              ok: true,
              environmentId: detail.environment.id,
              revision: nextRevision,
              providerVariables: { v: 1, persisted: true, variables: [], failures: [] },
            },
          };
        },
      },
    } as unknown as ActionExecutorContext;

    const firstRevision = detail.environment.revision;
    const refused = await set({
      serverId: 'home',
      environmentId: detail.environment.id,
      expectedRevision: firstRevision,
      collector: { machineId: 'collector' },
      publicCollectorDomain: selectedDomain,
    }, context);
    expect(refused).toMatchObject({
      ok: false,
      errorCode: 'provider_request_failed',
      details: {
        revision: firstRevision + 1,
        providerVariables: {
          persisted: true,
          failures: [
            { key: 'OTEL_EXPORTER_OTLP_ENDPOINT', code: 'provider_request_failed' },
            { key: 'OTEL_EXPORTER_OTLP_HEADERS', code: 'provider_request_failed' },
          ],
        },
      },
    });
    expect(invoked).toHaveLength(1);
    expect(currentBindings.some(b => b.purpose === 'variable' && b.name === endpointBinding.name)).toBe(true);

    // Retry with identical On inputs at the saved revision repairs the missing provider write.
    rejectProvider = false;
    const repaired = await set({
      serverId: 'home',
      environmentId: detail.environment.id,
      expectedRevision: firstRevision + 1,
      collector: { machineId: 'collector' },
      publicCollectorDomain: selectedDomain,
    }, context);
    expect(repaired).toMatchObject({ ok: true, revision: firstRevision + 2, state: 'redeploy_required' });
    expect(invoked).toHaveLength(2);

    // Once all telemetry keys are acknowledged at the current revision, equal-On is a no-op.
    const settled = await set({
      serverId: 'home',
      environmentId: detail.environment.id,
      expectedRevision: firstRevision + 2,
      collector: { machineId: 'collector' },
      publicCollectorDomain: selectedDomain,
    }, context);
    expect(settled).toMatchObject({ ok: true, revision: firstRevision + 2, state: 'redeploy_required' });
    expect(invoked).toHaveLength(2);
  });

  it('refuses managed collector setup on Cloudflare Pages', async () => {
    const detail = createDeploymentEnvironmentDetailV1();
    detail.environment.owner = { kind: 'account', accountId: 'owner' };
    detail.environment.telemetryMachineId = null;
    detail.environment.runtimeTargetLinkId = 'pages-link';
    const pagesLink = createDeploymentTargetLinkHeaderV1({
      id: 'pages-link',
      environmentId: detail.environment.id,
      targetKind: 'cloudflare-pages',
      machines: [],
      members: [],
      source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.cloudflare', localId: 'pages' } },
    });
    const invoked: unknown[] = [];
    const set = createEnvironmentTelemetrySetForHost({
      credentials: { token: 't', encryption: null, credentialProvenance: 'stored_session' } as never,
      serverId: 'home',
      serverHttpBaseUrl: 'https://home.test',
      readEnvironment: async () => ({
        environment: requireLiveDeploymentEnvironmentForHost(detail.environment),
        content: DeploymentEnvironmentContentV1Schema.parse({ ...detail.content, bindings: [] }),
        targetLinks: [pagesLink],
      }),
      readProject: async () => ({ name: 'Project' }),
      readMachine: async () => { throw new Error('unexpected machine read'); },
    });
    const context = {
      hostReviewedChild: { invoke: async (call: { input?: unknown }) => { invoked.push(call.input); return { ok: true, result: { ok: true } }; } },
    } as unknown as ActionExecutorContext;

    const refused = await set({
      serverId: 'home',
      environmentId: detail.environment.id,
      expectedRevision: detail.environment.revision,
      collector: { machineId: 'collector' },
    }, context);
    expect(refused).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    expect(invoked).toEqual([]);
  });
});

describe('Cloudflare collector exporter', () => {
  it('hands the admitted Domain and opaque bearer to the reviewed child and reports the Wrangler step', async () => {
    const owned = [{ type: 'traces', slug: 'traces-owned' }, { type: 'logs', slug: 'logs-owned' }];
    const configured = owned.map(destination => ({ ...destination, name: `${destination.type}-wrangler-name` }));
    const { result, invoked } = run({ encryptionMode: 'plain' }, [],
      { selected: true, publiclyServed: true, targetKind: 'cloudflare-workers' }, { owned, configured, failures: [] });
    await expect(result).resolves.toMatchObject({ ok: true, state: 'wrangler_required', destinations: configured });
    expect(invoked).toEqual([expect.objectContaining({ set: expect.arrayContaining([
      expect.objectContaining({ name: 'OTEL_EXPORTER_OTLP_ENDPOINT', managedBy: 'telemetry',
        source: { kind: 'value', value: 'https://collector.example.test/' } }),
      expect.objectContaining({ name: 'OTEL_EXPORTER_OTLP_HEADERS', managedBy: 'telemetry',
        source: { kind: 'secret', ref: 'happier:shared-secret:v1:resource-id', resourceRevision: 37 } }),
    ]) })]);
  });

  it('requires confirmation to move or turn off and keeps the provider handles only for the selected move', async () => {
    const owned = [{ type: 'traces', slug: 'traces-owned' }, { type: 'logs', slug: 'logs-owned' }];
    const configured = owned.map(destination => ({ ...destination, name: `${destination.type}-wrangler-name` }));
    const worker = { targetKind: 'cloudflare-workers', selected: true, publiclyServed: true } as const;
    const move = run({ encryptionMode: 'plain' }, [], { ...worker, move: true });
    const off = run({ encryptionMode: 'plain' }, [], { ...worker, off: true });
    for (const attempt of [move, off]) {
      await expect(attempt.result).resolves.toMatchObject({ ok: false, errorCode: 'telemetry_deletion_confirmation_required' });
      expect(attempt.invoked).toEqual([]);
    }
    const moved = run({ encryptionMode: 'plain' }, [], { ...worker, move: true, confirm: true }, { owned, configured, failures: [] });
    await expect(moved.result).resolves.toMatchObject({ ok: true, state: 'wrangler_required', destinations: configured });
    expect(moved.invoked).toEqual([expect.objectContaining({ telemetryMachineId: 'replacement-collector',
      set: expect.arrayContaining([expect.objectContaining({ name: 'OTEL_EXPORTER_OTLP_ENDPOINT',
        source: { kind: 'value', value: 'https://replacement.example.test/' } })]) })]);
    const removed = run({ encryptionMode: 'plain' }, [], { ...worker, off: true, confirm: true }, { owned: [], configured: [], failures: [] });
    await expect(removed.result).resolves.toMatchObject({ ok: true, state: 'redeploy_required' });
    await expect(removed.result).resolves.not.toHaveProperty('destinations');
    expect(removed.invoked).toEqual([expect.objectContaining({ telemetryMachineId: null, set: [],
      remove: [{ purpose: 'variable', name: 'OTEL_EXPORTER_OTLP_HEADERS', phase: 'runtime' }] })]);
  });

  it('requires the exact public Domain before writing Worker telemetry', async () => {
    const { result, invoked } = run({ encryptionMode: 'plain' }, [], { targetKind: 'cloudflare-workers' });
    await expect(result).resolves.toMatchObject({ ok: false, errorCode: 'collector_public_domain_required' });
    expect(invoked).toEqual([]);
  });

  it.each(['implicit', 'explicit'] as const)('retains the hosted endpoint for an %s selection of the current collector', async selection => {
    const detail = createDeploymentEnvironmentDetailV1();
    detail.environment.owner = { kind: 'account', accountId: 'owner' };
    detail.environment.telemetryMachineId = 'selected';
    detail.environment.runtimeTargetLinkId = 'platform-link';
    detail.targetLinks = [{ targetLink: createDeploymentTargetLinkHeaderV1({
      id: 'platform-link',
      environmentId: detail.environment.id,
      targetKind: 'cloudflare-workers',
      machines: [],
      members: [],
      source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.cloudflare', localId: 'workers' } },
    }) }];
    const content = DeploymentEnvironmentContentV1Schema.parse({
      ...detail.content,
      bindings: [
        {
          ...createDeploymentVariableBindingV1({
            phase: 'runtime',
            name: 'OTEL_EXPORTER_OTLP_ENDPOINT',
            source: { kind: 'value', value: 'https://collector.example.test/' },
          }),
          managedBy: 'telemetry',
        },
        {
          ...createDeploymentVariableBindingV1({
            phase: 'runtime',
            name: 'OTEL_EXPORTER_OTLP_HEADERS',
            source: { kind: 'secret', ref: 'happier:shared-secret:v1:resource-id', resourceRevision: 37 },
          }),
          managedBy: 'telemetry',
          valueFormat: 'otelAuthorizationHeader',
        },
      ],
    });
    const invoked: unknown[] = [];
    const readProjectCalls: boolean[] = [];
    const set = createEnvironmentTelemetrySetForHost({
      credentials: { token: 't', encryption: null, credentialProvenance: 'stored_session' } as never,
      serverId: 'home',
      serverHttpBaseUrl: 'https://home.test',
      readEnvironment: async () => ({
        environment: requireLiveDeploymentEnvironmentForHost(detail.environment),
        content,
        targetLinks: detail.targetLinks.map(link => link.targetLink),
      }),
      readProject: async (_env, _ctx, readDefault) => {
        readProjectCalls.push(readDefault);
        return { name: 'Project', telemetryMachineId: 'project-default' };
      },
      readMachine: async machineId => {
        expect(machineId).toBe('selected');
        return {
          encryptionMode: 'plain',
          deploymentApp: collectorApp,
          installationPublicKey: Buffer.from(rowKey).toString('base64'),
          metadata: collectorRoleMetadata,
        };
      },
    });
    const context = {
      hostReviewedChild: {
        invoke: async (call: { input?: unknown }) => {
          invoked.push(call.input);
          return {
            ok: true,
            result: {
              ok: true,
              environmentId: detail.environment.id,
              revision: detail.environment.revision + 1,
              providerVariables: {
                v: 1,
                persisted: true,
                variables: [],
                failures: [],
                telemetryDestination: { owned: [], configured: [], failures: [] },
              },
            },
          };
        },
      },
    } as unknown as ActionExecutorContext;

    const result = await set({
      serverId: 'home',
      environmentId: detail.environment.id,
      expectedRevision: detail.environment.revision,
      ...(selection === 'explicit' ? { collector: { machineId: 'selected' } } : {}),
      capabilities: { metrics: true },
    }, context);
    expect(result).toMatchObject({ ok: true, environmentId: detail.environment.id, revision: detail.environment.revision + 1 });
    expect(readProjectCalls).toEqual([false]);
    expect(invoked).toEqual([expect.objectContaining({
      telemetryMachineId: 'selected',
      set: expect.arrayContaining([
        expect.objectContaining({ name: 'OTEL_EXPORTER_OTLP_ENDPOINT', managedBy: 'telemetry',
          source: { kind: 'value', value: 'https://collector.example.test/' } }),
      ]),
    })]);
  });

  it('retries Worker activation when On inputs are unchanged after allocation', async () => {
    const destination = {
      owned: [{ type: 'traces', slug: 'happier-traces' }, { type: 'logs', slug: 'happier-logs' }],
      configured: [{ type: 'traces', slug: 'happier-traces', name: 'Happier traces' },
        { type: 'logs', slug: 'happier-logs', name: 'Happier logs' }],
      failures: [],
    };
    const installed = run({ encryptionMode: 'plain' }, [],
      { targetKind: 'cloudflare-workers', selected: true, publiclyServed: true }, { ...destination, configured: [] });
    await expect(installed.result).resolves.toMatchObject({ ok: true, state: 'redeploy_required' });
    const patch = DeploymentBindingsPatchV1Schema.parse({
      set: (installed.invoked[0] as { set: unknown }).set, remove: [],
    });
    const bindings = applyEnvironmentSecretBindingsPatchV1([], patch, randomUUID);

    const repeat = run({ encryptionMode: 'plain' }, [], {
      targetKind: 'cloudflare-workers', incumbent: { bindings },
    }, destination);
    await expect(repeat.result).resolves.toMatchObject({ ok: true, revision: repeat.revision + 1, state: 'wrangler_required' });
    expect(repeat.invoked).toHaveLength(1);
    expect(repeat.invoked[0]).toMatchObject({ set: patch.set });
  });

  it.each([
    ['settled removal', [] as const, 0],
    ['incomplete removal', [{ type: 'traces' as const, slug: 'happier-traces' }] as const, 1],
  ] as const)('handles equal Cloudflare Worker Off after %s', async (_label, ownedTelemetryDestinations, expectedInvocations) => {
    const detail = createDeploymentEnvironmentDetailV1();
    detail.environment.owner = { kind: 'account', accountId: 'owner' };
    detail.environment.telemetryMachineId = null;
    detail.environment.runtimeTargetLinkId = 'platform-link';
    const targetLink = createDeploymentTargetLinkHeaderV1({
      id: 'platform-link',
      environmentId: detail.environment.id,
      targetKind: 'cloudflare-workers',
      machines: [],
      members: [],
      source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.cloudflare', localId: 'workers' } },
    });
    const invoked: unknown[] = [];
    const set = createEnvironmentTelemetrySetForHost({
      credentials: { token: 't', encryption: null, credentialProvenance: 'stored_session' } as never,
      serverId: 'home',
      serverHttpBaseUrl: 'https://home.test',
      readEnvironment: async () => ({
        environment: requireLiveDeploymentEnvironmentForHost(detail.environment),
        content: DeploymentEnvironmentContentV1Schema.parse({ ...detail.content, bindings: [] }),
        targetLinks: [targetLink],
      }),
      readRuntimeTargetLinkContent: async link => {
        expect(link.id).toBe('platform-link');
        return { ownedTelemetryDestinations: [...ownedTelemetryDestinations] };
      },
      readProject: async () => { throw new Error('unexpected project read'); },
      readMachine: async () => { throw new Error('unexpected machine read'); },
    });
    const context = {
      hostReviewedChild: {
        invoke: async (call: { input?: unknown }) => {
          invoked.push(call.input);
          return {
            ok: true,
            result: {
              ok: true,
              environmentId: detail.environment.id,
              revision: detail.environment.revision + 1,
              providerVariables: {
                v: 1,
                persisted: true,
                variables: [],
                failures: [],
                telemetryDestination: {
                  owned: [...ownedTelemetryDestinations],
                  configured: [],
                  failures: [{ type: 'traces', code: 'provider_request_failed' }],
                },
              },
            },
          };
        },
      },
    } as unknown as ActionExecutorContext;

    const result = await set({
      serverId: 'home',
      environmentId: detail.environment.id,
      expectedRevision: detail.environment.revision,
      collector: null,
    }, context);
    expect(invoked).toHaveLength(expectedInvocations);
    if (expectedInvocations === 0) {
      expect(result).toMatchObject({ ok: true, environmentId: detail.environment.id, revision: detail.environment.revision, state: 'redeploy_required' });
    } else {
      expect(result).toMatchObject({ ok: false, errorCode: 'provider_request_failed' });
    }
  });
});
