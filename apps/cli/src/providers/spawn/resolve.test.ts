import { isRecord } from '@happier-dev/protocol/common/records';
import { withSavedSecretMaterializer } from '@/settings/secrets/savedSecretCatalog.testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { getAgentStaticModels } from '@happier-dev/agents';
import { resolveApplicableSessionConfigOptionOverridesFromMetadataSnapshot } from '@happier-dev/agent-session-host/nativeSessionConfiguration';
import { buildInactiveSessionResumeSpawnOptions } from '@/daemon/sessions/runtimeSnapshot/buildInactiveSessionResumeSpawnOptions';
import * as persistence from '@/persistence';
import type { AgentProviderBindingMaterializeInput } from '@happier-dev/plugin-sdk/agents/runtime';
// Composed first-party test: exercise the native materializer, not a replacement
// for the internal binding logic. No production host/plugin import is introduced.
import { CODEX_PROVIDER_SECRET_ENV_KEY } from '../../../../../packages/plugins/codex/src/agent/providerBinding/adapter';
import { CODEX_OPENAI_CONNECTED_ACCOUNT_SERVICE_KEY } from '../../../../../packages/plugins/codex/src/constants';
import { KIMI_PROVIDER_BINDING_ADAPTER_V1 } from '../../../../../packages/plugins/kimi/src/agent/providerBinding';
import { PLUGIN_MANIFEST as KIMI_PLUGIN_MANIFEST } from '../../../../../packages/plugins/kimi/src/manifest';
import { PLUGIN_MANIFEST as OPENCODE_PLUGIN_MANIFEST } from '../../../../../packages/plugins/opencode/src/manifest';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { OPENCODE_CONFIG_CONTENT_ENV_KEY, OPENCODE_PROVIDER_BINDING_ADAPTER_V1 } from '../../../../../packages/plugins/opencode/src/agent/providerBinding/adapter';
import { materializeRunnerManagedProviderAgentBinding } from '@/daemon/agentRuntime/materializeRunnerManagedProviderAgentBinding';
import { applySessionProviderBindingMetadataV1, readSessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { createServer } from 'node:http';
import { once } from 'node:events';

import {
  DEFAULT_PROVIDER_SETTINGS_V1,
  AccountSettingsSchema,
  FeaturesResponseSchema,
  sealSavedSecretResourceStoredContentV1,
  ProviderConnectionIdSchema,
  ProviderContributionV1Schema,
  ProviderRuntimeStateFileV1Schema,
  ProviderSettingsV1Schema,
  PluginAgentContributionV2Schema,
  createProviderAccountGrantFingerprintV1,
  createProviderCatalogFingerprintV1,
  createProviderMachineGrantFingerprintV1,
  createProviderManagedProbeRequestFingerprintV1,
  createProviderObservationAuthorizationFingerprintV1,
  createProviderProbeRequestFingerprintV1,
  createProviderUsageRequestFingerprintV1,
  encryptSecretStringV1,
  resolveProviderManagedRuntimeFromContributionV1,
  type AgentProviderRequirementsV1,
  type ProviderSettingsV1,
} from '@happier-dev/protocol';
import {
  resolveExecutablePluginRuntimeRegistry,
  type ResolvedExecutablePluginRuntimeRegistry,
} from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { materializeLeasedAgentProviderBinding } from '@/plugins/runtime/providerBindings/adapter';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import type {
  ResolvedContributionRegistry,
  ResolvedManagedProviderRuntime,
  ResolvedProviderContribution,
} from '@/plugins/projection/registry/types';
import {
  getActiveAccountSettingsSnapshot,
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
  type ActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { SavedSecretCatalogResourceInputV1 } from '@/settings/secrets/savedSecretCatalog';
import { hydrateSavedSecretCatalog } from "@/settings/secrets/savedSecretCatalogRead";
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import {
  resolveManagedProviderPurposeBindingSnapshot,
  type ResolveManagedProviderPurposeBindingIntent,
} from '@/providers/managed/resolvePurposeBindingSnapshot';
import type {
  AuthorizedSessionModelTransitionTarget,
} from '@/providers/sessions/sessionModelTransitionCoordinator';
import { createSessionModelTransitionAuthorizer } from '@/providers/sessions/authorizeSessionModelTransitionTarget';
import { resolveProviderAuthorizationApplyPolicyForActiveBinding } from '@/providers/sessions/providerAuthorizationApplyPolicy';
import { composeProviderSettingsV1, DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { prepareProviderConnectionImportV1 } from '@happier-dev/protocol/providers/connections/providerConnectionsCatalogV1';
import { normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { projectProviderModelSourceStateV1 } from '@happier-dev/protocol/providers/binding-compatibility';
import * as bindingCompatibility from '@happier-dev/protocol/providers/binding-compatibility';

import { resolveProviderConnectionForMachine } from '../registry';
import { resolveProviderContributionRegistryView } from '../registry/contributions';
import { projectManifestAgentContribution } from '@/plugins/projection/registry/projectManifestAgentContribution';
import type { ProviderContributionRegistryView } from '../registry/types';
import { resolveProviderModelCompatibility } from '../catalog/compatibility';
import { createProviderCatalogRefreshFingerprint } from '../probe/catalog';
import {
  createRuntimeProviderSpawnAuthorizationAttempt,
} from './authorize';
import {
  resolveProviderModelLoadAuthorization,
  resolveProviderProbeAuthorization,
  prepareProviderSpawnAuthorization,
  resolveProviderSpawnDefinitiveRejection,
  resolveProviderSpawnAuthorization,
  selectProviderSpawnRoleModels,
} from './resolve';
import { collectProviderConnectionDnsEvidence } from '../registry/dnsEvidence';
import { createRuntimeProviderProbeAuthorizationPort } from './probePort';
import { assessProviderEndpoint } from '@happier-dev/protocol/providers/safety/url';
import * as spawnResolution from './resolve';
import * as runtimeCatalog from './runtimeCatalog';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProviderRuntimeStateStore } from '../runtimeState';
import { createProviderCatalogService } from '../probe/catalog';
import { createProviderProbeHttpClient } from '../probe/client';
import { createProviderOperationLifetime } from '../operationLifetime';
import { admitRuntimeProviderSavedSecret } from './runtimeCredential';
import { refreshProviderConnectionUsage } from '@/daemon/connectedServices/accountUsage/providerConnectionUsage';
import { CLIPROXYAPI_PROVIDER_CONTRIBUTION } from '../../../../../packages/plugins/cliproxyapi/src/provider/contribution';
import { readLeasedAgentProviderBindingAdapter } from '@/plugins/runtime/providerBindings/adapter';

const connectionId = ProviderConnectionIdSchema.parse('pc_gateway');

function readOpenCodeInlineConfig(output: Awaited<ReturnType<typeof materializeLeasedAgentProviderBinding>>) {
  if (output.kind !== 'spawnEnv') throw new Error('Expected OpenCode environment materialization');
  const content = output.env.find(({ name }) => name === OPENCODE_CONFIG_CONTENT_ENV_KEY)?.value;
  if (typeof content !== 'string') throw new Error('Expected OpenCode inline config');
  return JSON.parse(content) as {
    model: string;
    agent?: { build?: { temperature?: number } };
    provider: Record<string, {
      npm: string;
      options: { baseURL: string };
      models: Record<string, { limit?: { output: number } }>;
    }>;
  };
}

describe('declared Provider model roles', () => {
  it('selects only the selected adapter roles, including roles outside the built-in vocabulary', () => {
    const unrelatedModels = Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`unrelated-${index}`, 'unrelated-model']));
    Object.defineProperty(unrelatedModels, 'unrelated-secret-role', {
      enumerable: true,
      get() { throw new Error('Unselected roles must not be read during admission'); },
    });
    expect(selectProviderSpawnRoleModels({
      adapter: { modelRoles: [{ id: 'reviewer', title: 'Reviewer' }] },
      configuredModels: Object.assign(unrelatedModels, { reviewer: 'review-model' }),
    })).toEqual({ reviewer: 'review-model' });
    expect(selectProviderSpawnRoleModels({
      adapter: { modelRoles: [{ id: 'reviewer', title: 'Reviewer' }] },
      configuredModels: {},
    })).toEqual({});
  });
});
const contributionKey = 'acme.gateway/gateway';
const canonicalContributionKey = contributionKey;
const key = new Uint8Array(32).fill(5);

const definition = ProviderContributionV1Schema.parse({
  v: 1,
  id: 'gateway',
  name: 'Gateway',
  kind: 'cloud',
  endpointTemplates: [{
    id: 'responses',
    protocol: 'openai-responses',
    baseUrl: 'https://gateway.example/v1',
    capabilities: {
      streaming: 'supported', toolRoundTrips: 'supported',
      statefulResponses: 'supported', reasoningControls: 'supported',
    },
  }],
  credential: {
    kind: 'apiKey',
    required: true,
    transports: [{
      id: 'bearer', protocols: ['openai-responses'], uses: ['probe', 'runtime'],
      destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
    }],
  },
  catalog: {
    source: 'static+probe', manualModelPolicy: 'allowed',
    staticModels: [{ id: 'model-a', name: 'Model A', capabilities: { toolRoundTrips: 'supported' } }],
    probes: [{ endpointTemplateId: 'responses', path: '/models', parser: 'openai-models' }],
  },
  compatibilityOverrides: [{
    agentTargetKey: 'agent:happier.agent.codex/codex', protocol: 'openai-responses', status: 'verified', reason: 'integration proof',
    evidence: { sourceUrls: ['https://docs.example/provider'], verifiedAt: '2026-07-10', testIds: ['codex-start'] },
  }],
});

const contribution: ResolvedProviderContribution = {
  provenance: 'external',
  source: { kind: 'path' },
  pluginId: 'acme.gateway',
  identity: { pluginId: 'acme.gateway', localId: 'gateway' },
  definition,
};

const authoritativeContribution: ResolvedProviderContribution = {
  ...contribution,
  definition: ProviderContributionV1Schema.parse({
    ...definition,
    catalog: {
      ...definition.catalog,
      membershipPolicy: 'probe-authoritative',
    },
  }),
};

const registry = { providersByContributionKey: new Map([[canonicalContributionKey, contribution]]) };
const authoritativeRegistry = {
  providersByContributionKey: new Map([[canonicalContributionKey, authoritativeContribution]]),
};
const dns = new Map([['https://gateway.example/v1', ['1.1.1.1']]]);

/** A person's own key, as the Home keeps it. */
function savedKey(resourceId: string, value: string, revision = 1): SavedSecretCatalogResourceInputV1 {
  return { resourceId, ownerAccountId: 'account-usage', relationship: 'owner', displayName: resourceId, kind: 'apiKey', revision, materialStatus: 'ready',
    encryptionMode: 'plain', capabilities: { use: true },
    storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
      content: { v: 1, name: resourceId, kind: 'apiKey', value } }) };
}
const inferenceKeyRef = formatSharedSavedSecretRefV1('secret-a');
const billingKeyRef = formatSharedSavedSecretRefV1('secret-billing');

describe('declared Provider usage authorization', () => {
  it('isolates an admitted billing origin and credential from the inference route', async () => {
    const origin = 'https://billing.example';
    const billingHeaders = { 'x-organization': 'member-org' };
    const usageDefinition = ProviderContributionV1Schema.parse({ ...definition,
      endpointTemplates: [{ ...definition.endpointTemplates[0], publicHeaders: { ...billingHeaders, 'x-inference-route': 'route-selection' } }],
      usageSources: [{
      id: 'balance', endpointTemplateId: 'responses', path: '/profile/balance', parser: 'example-balance',
      billingCredential: { origin, slotId: 'billingKey', forwardPublicHeaders: ['x-organization'],
        destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } },
    }] });
    const usageRegistry = { providersByContributionKey: new Map([[canonicalContributionKey, { ...contribution, definition: usageDefinition }]]) };
    const settings = grantedSettings(usageRegistry);
    const source = usageDefinition.usageSources![0]!;
    const request = {
      purpose: 'usage' as const, usageSourceId: source.id, connectionId, machineId: 'machine-a',
      endpointTemplateId: 'responses', protocol: 'openai-responses' as const, endpointUrl: origin,
      path: source.path, parser: source.parser,
      probeRequestFingerprint: createProviderUsageRequestFingerprintV1({ endpointUrl: origin, source, publicHeaders: billingHeaders }),
    };
    const accountSettings = AccountSettingsSchema.parse({});
    const savedSecretResources = [savedKey('secret-a', 'inference'), savedKey('secret-billing', 'billing')];
    const bound = { ...settings, secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: inferenceKeyRef, billingKey: billingKeyRef } } } };
    const makePort = (providerSettings: ProviderSettingsV1) => createRuntimeProviderProbeAuthorizationPort({
      registry: usageRegistry, resolveAddresses: async () => ['1.1.1.1'], getAccountSettingsSnapshot: () => ({
        source: 'network', settings: accountSettings, settingsVersion: 1, loadedAtMs: 1,
        settingsSecretsReadKeys: [], savedSecretCatalogState: 'ready', savedSecretResources, scopeKey: 'account-usage',
        providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(providerSettings).catalog },
      }),
    });
    await expect(makePort(settings).authorize(request)).resolves.toMatchObject({ ok: false, error: { code: 'provider_secret_missing' } });
    const port = makePort(bound);
    const authorized = await port.authorize(request);
    if (!authorized.ok || !authorized.credentialRef) throw new Error(`Expected the explicitly bound billing credential: ${JSON.stringify(authorized)}`);
    expect(authorized.credentialRef.reference).toMatchObject({ kind: 'apiKey', secretId: billingKeyRef });
    const assess = (url: string) => assessProviderEndpoint(url, { purpose: 'configuration', resolvedAddresses: ['1.1.1.1'] });
    await expect(port.authorizeDestination(authorized.ticket, request, assess(`${origin}${source.path}`))).resolves.toEqual({ ok: true });
    await expect(port.authorizeDestination(authorized.ticket, request, assess(`https://gateway.example${source.path}`))).resolves.toMatchObject({
      ok: false, error: { code: 'provider_authorization_changed' },
    });
    await expect(port.authorize({ ...request, endpointUrl: 'https://unrelated.example' })).resolves.toMatchObject({ ok: false });

    const resolved = resolveProviderConnectionForMachine({ connectionId, machineId: 'machine-a', providerSettings: bound,
      registry: usageRegistry, dnsEvidenceByEndpointUrl: dns });
    if (resolved.status !== 'resolved') throw new Error('Expected the granted usage connection');
    let redirected = false;
    const requests: string[] = [];
    const client = createProviderProbeHttpClient({ resolveAddresses: async () => ['1.1.1.1'], transport: async outbound => {
      requests.push(outbound.url);
      expect(outbound.headers).toMatchObject({ ...billingHeaders, authorization: 'Bearer billing' });
      expect(outbound.headers['x-inference-route']).toBeUndefined();
      return redirected
        ? { status: 302, headers: { location: 'https://unrelated.example/profile' }, body: Buffer.alloc(0) }
        : { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from('{"balance":0}') };
    } });
    const refresh = () => refreshProviderConnectionUsage({ connection: resolved.record, providerSettings: bound,
      authorization: port, admitSource: async () => ({ ok: true }), client, staleAfterMs: 1000,
      operationScope: { lifetime: createProviderOperationLifetime({}) },
      parsers: { activationOccurrenceId: 'activation', isCurrent: () => true,
        parsersByFormat: { 'example-balance': body => {
          if (!body || typeof body !== 'object' || !('balance' in body) || body.balance !== 0) throw new Error('Unexpected balance');
          return { meters: [], accountCredits: { remaining: body.balance } };
        } } },
    });
    await expect(refresh()).resolves.toMatchObject({ status: 'success', sources: [{ status: 'ok',
      snapshot: { meters: [{ meterId: 'account-credits', remaining: 0, used: null, limit: null, currency: 'USD' }] } }] });
    redirected = true;
    await expect(refresh()).resolves.toMatchObject({ status: 'success', sources: [{ status: 'error',
      error: { code: 'provider_probe_response_invalid' } }] });
    expect(requests).toEqual([`${origin}${source.path}`, `${origin}${source.path}`]);
  });

  it('uses only its declared billing slot and fences replacement without changing inference authorization', async () => {
    const usageDefinition = ProviderContributionV1Schema.parse({ ...definition, usageSources: [{
      id: 'credits', endpointTemplateId: 'responses', path: '/credits', parser: 'example-credits',
      billingCredential: { slotId: 'managementKey', destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } },
    }, { id: 'key-info', endpointTemplateId: 'responses', path: '/key-info', parser: 'example-key-info' }] });
    const usageRegistry = { providersByContributionKey: new Map([[canonicalContributionKey, { ...contribution, definition: usageDefinition }]]) };
    const settings = grantedSettings(usageRegistry);
    const source = usageDefinition.usageSources![0]!;
    const request = { purpose: 'usage' as const, usageSourceId: source.id,
      connectionId, machineId: 'machine-a', endpointTemplateId: 'responses', protocol: 'openai-responses' as const,
      endpointUrl: 'https://gateway.example/v1', path: source.path, parser: source.parser,
      probeRequestFingerprint: createProviderUsageRequestFingerprintV1({ endpointUrl: 'https://gateway.example/v1', source, publicHeaders: {} }) };
    const accountSettings = AccountSettingsSchema.parse({});
    const savedSecretResources = [savedKey('secret-a', 'inference'), savedKey('secret-billing', 'billing')];
    const authorize = (providerSettings: ProviderSettingsV1) => resolveProviderProbeAuthorization(withSavedSecretMaterializer({ request, accountSettings, savedSecretResources,
      providerSettings, registry: usageRegistry, dnsEvidenceByEndpointUrl: dns }));
    expect(authorize(settings)).toMatchObject({ ok: false, error: { code: 'provider_secret_missing' } });
    const bound = { ...settings, secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: inferenceKeyRef, managementKey: billingKeyRef } } } };
    expect(authorize(bound)).toMatchObject({ ok: true, credentialRef: { reference: { kind: 'apiKey', secretId: billingKeyRef } } });
    let current: ActiveAccountSettingsSnapshot = { source: 'network', settings: accountSettings, settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], savedSecretCatalogState: 'ready', savedSecretResources, scopeKey: 'account-usage',
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(bound).catalog } };
    const port = createRuntimeProviderProbeAuthorizationPort({ registry: usageRegistry, getAccountSettingsSnapshot: () => current,
      resolveAddresses: async () => ['1.1.1.1'] });
    const authorized = await port.authorize(request);
    if (!authorized.ok || !authorized.credentialRef) throw new Error(`Expected billing authorization: ${JSON.stringify(authorized)}`);
    const material = await port.resolveCredential(authorized.credentialRef);
    expect(material).toMatchObject({ ok: true, lease: { credential: { value: 'Bearer billing' } } });
    if (material.ok) material.lease.close();
    const catalogRequest = { ...request, purpose: 'catalog' as const, path: '/models', parser: 'openai-models',
      probeRequestFingerprint: createProviderProbeRequestFingerprintV1({ method: 'GET', endpointUrl: request.endpointUrl,
        path: '/models', parser: 'openai-models', publicHeaders: {} }) };
    const inference = await port.authorize(catalogRequest);
    if (!inference.ok) throw new Error('Expected inference credential authorization');
    expect(inference.credentialRef).toMatchObject({ reference: { secretId: inferenceKeyRef } });
    const keyInfo = usageDefinition.usageSources![1]!;
    expect(await port.authorize({ ...request, usageSourceId: keyInfo.id, path: keyInfo.path, parser: keyInfo.parser,
      probeRequestFingerprint: createProviderUsageRequestFingerprintV1({ endpointUrl: request.endpointUrl, source: keyInfo, publicHeaders: {} }),
    })).toMatchObject({ ok: true, credentialRef: { reference: { secretId: inferenceKeyRef } } });
    current = { ...current, savedSecretResources: [savedSecretResources[0]!, savedKey('secret-billing', 'rotated-billing', 2)] };
    expect(await port.revalidate(authorized.ticket, request)).toEqual({ ok: true });
    const retainedMaterial = await port.resolveCredential(authorized.credentialRef);
    expect(retainedMaterial).toMatchObject({ ok: true, lease: { credential: { value: 'Bearer billing' } } });
    if (retainedMaterial.ok) retainedMaterial.lease.close();
    expect(await port.revalidate(inference.ticket, catalogRequest)).toEqual({ ok: true });
    current = { ...current, providerConnectionsCatalog: { status: 'ready', revision: 2, catalog: splitProviderSettingsV1(settings).catalog } };
    expect(await port.revalidate(authorized.ticket, request)).toEqual({ ok: true });
    expect(await port.authorize(request)).toMatchObject({ ok: false, error: { code: 'provider_secret_missing' } });
    expect(await port.revalidate(inference.ticket, catalogRequest)).toEqual({ ok: true });
    expect(await port.authorize({ ...request, usageSourceId: 'undeclared' })).toMatchObject({ ok: false, error: { code: 'provider_probe_authorization_invalid' } });
  });
});

const managedContribution: ResolvedProviderContribution = {
  ...contribution,
  provenance: 'first_party',
  source: { kind: 'bundled' },
  definition: ProviderContributionV1Schema.parse({
    ...definition,
    catalog: {
      ...definition.catalog,
      sourceRegistryVersion: 'gateway-registry:v1',
    },
    connectedAccounts: [{
      purpose: 'upstream',
      service: {
        pluginId: 'happier.connected-account.example',
        localId: 'example',
      },
      required: true,
      materializationKinds: ['httpHeaders'],
    }],
    requestAuthUses: [{
      purpose: 'upstream',
      materialization: {
        kind: 'httpHeaders',
        origin: 'https://api.example.test',
        headerNames: ['authorization'],
      },
    }],
    managedRuntime: {
      kind: 'managed',
      endpointTemplateIds: ['responses'],
    },
  }),
};
const managedRegistry = {
  providersByContributionKey: new Map([[canonicalContributionKey, managedContribution]]),
};

function providerSettings(): ProviderSettingsV1 {
  return ProviderSettingsV1Schema.parse({
    ...DEFAULT_PROVIDER_SETTINGS_V1,
    connections: [{
      v: 1, id: connectionId, source: { kind: 'contribution', contributionKey }, role: 'default',
      displayName: 'Gateway', displayNameMode: 'automatic', revision: 7, createdAt: 1, updatedAt: 1,
    }],
  });
}

function grantedSettings(
  providerRegistry: ProviderContributionRegistryView = registry,
): ProviderSettingsV1 {
  const initial = providerSettings();
  const resolution = resolveProviderConnectionForMachine({
    connectionId, machineId: 'machine-a', providerSettings: initial,
    registry: providerRegistry, dnsEvidenceByEndpointUrl: dns,
  });
  if (resolution.status !== 'resolved') throw new Error('Expected connection');
  return ProviderSettingsV1Schema.parse({
    ...initial,
    accountGrants: [{
      v: 1,
      connectionId,
      connectionSecurityFingerprint: resolution.record.connectionSecurityFingerprint,
      confirmedAt: 1,
    }],
    secretBindingsByConnectionId: { pc_gateway: { account: { apiKey: 'secret-a' } } },
  });
}

function grantedSettingsForConnection(connectionIdOverride: string): ProviderSettingsV1 {
  const parsedConnectionId = ProviderConnectionIdSchema.parse(connectionIdOverride);
  const initial = ProviderSettingsV1Schema.parse({
    ...DEFAULT_PROVIDER_SETTINGS_V1,
    connections: [{
      v: 1, id: parsedConnectionId, source: { kind: 'contribution', contributionKey }, role: 'default',
      displayName: 'Gateway', displayNameMode: 'automatic', revision: 0, createdAt: 1, updatedAt: 1,
    }],
  });
  const resolution = resolveProviderConnectionForMachine({
    connectionId: parsedConnectionId,
    machineId: 'machine-a',
    providerSettings: initial,
    registry,
    dnsEvidenceByEndpointUrl: dns,
  });
  if (resolution.status !== 'resolved') throw new Error('Expected connection');
  return ProviderSettingsV1Schema.parse({
    ...initial,
    accountGrants: [{
      v: 1,
      connectionId: parsedConnectionId,
      connectionSecurityFingerprint: resolution.record.connectionSecurityFingerprint,
      confirmedAt: 1,
    }],
    secretBindingsByConnectionId: {
      [parsedConnectionId]: { account: { apiKey: 'secret-a' } },
    },
  });
}

function managedGrantedSettings(
  providerRegistry: Readonly<{
    providersByContributionKey:
      ReadonlyMap<string, ResolvedProviderContribution>;
  }> = managedRegistry,
  gatewayMachineId?: string,
): ProviderSettingsV1 {
  const initial = ProviderSettingsV1Schema.parse({
    ...DEFAULT_PROVIDER_SETTINGS_V1,
    connections: [{
      v: 1,
      id: connectionId,
      source: { kind: 'contribution', contributionKey },
      role: 'default',
      displayName: 'Gateway',
      displayNameMode: 'automatic',
      deployment: { kind: 'managedLocal' },
      ...(gatewayMachineId ? { gatewayPlacement: { kind: 'machine', machineId: gatewayMachineId } } : {}),
      purposeBindingDefaults: {
        upstream: {
          kind: 'account',
          account: {
            service: {
              pluginId: 'happier.connected-account.example',
              localId: 'example',
            },
            accountId: 'account-a',
          },
        },
      },
      revision: 7,
      createdAt: 1,
      updatedAt: 1,
    }],
  });
  const resolution = resolveProviderConnectionForMachine({
    connectionId,
    machineId: 'machine-a',
    providerSettings: initial,
    registry: providerRegistry,
    dnsEvidenceByEndpointUrl: new Map(),
  });
  if (resolution.status !== 'resolved') throw new Error('Expected managed connection');
  return ProviderSettingsV1Schema.parse({
    ...initial,
    machineGrants: [{
      v: 1,
      connectionId,
      machineId: 'machine-a',
      connectionSecurityFingerprint: resolution.record.connectionSecurityFingerprint,
      endpointSetFingerprint: resolution.record.endpointSetFingerprint,
      confirmedAt: 1,
    }],
  });
}

function agentProviderSupport(
  supportsFreeformModelIds = true,
  applyPolicy: 'live' | 'restart_session' | 'unsupported' = 'restart_session',
  supportsNoAuth = false,
): AgentProviderRequirementsV1 {
  return {
    acceptsProtocols: ['openai-responses'],
    required: { streaming: true, toolRoundTrips: true },
    credentialSupport: {
      supportsNoAuth,
      apiKeyTransports: [{
        protocol: 'openai-responses',
        destination: { kind: 'httpHeader', names: ['authorization'], formats: ['bearer'] },
      }],
    },
    authIsolation: { suppressConnectedServiceIds: ['openai-codex'], ownedEnvKeys: ['PROVIDER_KEY'] },
    materialization: 'engineConfig', applyPolicy, supportsFreeformModelIds, supportsReasoningEffort: true,
  };
}

function exactManagedProviderRuntime(
  isCurrent: () => boolean = () => true,
): ResolvedManagedProviderRuntime {
  return Object.freeze({
    runtime: Object.freeze({
      async start() {
        throw new Error('Managed Provider runtime is not invoked by authorization');
      },
    }),
    activationOccurrenceId: 'managed-provider-generation-p',
    sourceCustody: {
      kind: 'managed' as const,
      immutableGenerationId: 'managed-provider-generation-p',
      installSource: 'localPath' as const,
    },
    isCurrent,
  });
}

function lease(
  prepare = vi.fn(() => ({ v: 1 as const, materialization: 'engineConfig' as const, adapterBindingKey: 'gateway' })),
  supportsFreeformModelIds = true,
  applyPolicy: 'live' | 'restart_session' | 'unsupported' = 'restart_session',
  providersByContributionKey: ReadonlyMap<string, ResolvedProviderContribution> =
    registry.providersByContributionKey,
  supportsNoAuth = false,
  retainedGenerationCurrent: () => boolean = () => true,
  consumesRoleModels = false,
  credentialSupport?: AgentProviderRequirementsV1['credentialSupport'],
  acceptsProtocols?: AgentProviderRequirementsV1['acceptsProtocols'],
  reasoningEffortValues?: readonly string[],
  sendsUnlistedReasoningEffort: AgentProviderRequirementsV1['sendsUnlistedReasoningEffort'] | null = 'any_model',
): PluginRuntimeRegistryLease {
  const defaults = agentProviderSupport(
    supportsFreeformModelIds,
    applyPolicy,
    supportsNoAuth,
  );
  const support = { ...defaults, ...(credentialSupport ? { credentialSupport } : {}), ...(acceptsProtocols ? { acceptsProtocols } : {}),
    ...(reasoningEffortValues ? { reasoningEffortValues } : {}), ...(sendsUnlistedReasoningEffort ? { sendsUnlistedReasoningEffort } : {}) };
  const registryRuntime = {
    contributes: {
      agentDefinitionsById: new Map([['codex', {
        definition: { id: 'codex', kindVersion: 1, providerRequirements: support },
      }]]),
      providersByContributionKey,
    },
    agentRuntimesByAgentId: new Map([['codex', {
      hasPrimaryRuntime: true,
      pluginId: 'happier.agent.codex',
      pluginVersion: '1.0.0',
      agentId: 'codex',
      generation: 'fixture-generation',
      providerBinding: {
        v: 1, adapterVersion: 3, prepare,
        ...(consumesRoleModels ? { modelRoles: ['fast', 'default', 'strongest', 'reviewer'].map(id => ({ id, title: id })) } : {}),
        materialize: vi.fn(async ({ credential }: AgentProviderBindingMaterializeInput) => ({ v: 1, kind: 'engineConfig',
          env: [{ name: 'PROVIDER_KEY', value: credential.kind === 'apiKey' ? credential.value : '', source: 'provider' }], engineConfig: {} })),
      },
      isCurrent: () => true,
      retirementSignal: new AbortController().signal,
      createRuntime: vi.fn(),
    }]]),
    acquireManagedProviderRuntime: vi.fn(async (ref) => {
      const candidate = [...providersByContributionKey.values()].find(
        (provider) => (
          provider.identity.pluginId === ref.pluginId
          && provider.identity.localId === ref.localId
        ),
      );
      return candidate?.definition.managedRuntime?.kind === 'managed'
        ? exactManagedProviderRuntime(
            retainedGenerationCurrent,
          )
        : null;
    }),
  } as unknown as ResolvedExecutablePluginRuntimeRegistry;
  return {
    registry: registryRuntime,
    source: 'active',
    durableRevision: -1,
    release: vi.fn(async () => undefined),
  };
}

function accountSettings(settings: unknown) {
  const encryptedValue = encryptSecretStringV1('secret-value', key, (length) => new Uint8Array(length).fill(2));
  return {
    providerSettingsV1: settings,
    secrets: [{ id: 'secret-a', encryptedValue: { _isSecretValue: true, encryptedValue } }],
  };
}

/**
 * A probe-less Provider: its manifest is the complete set of model ids, so the
 * cold phase can prove an unlisted id invalid without any runtime observation.
 *
 * This is the shape shipped by static Providers such as Z.AI and MiniMax, which
 * still allow manual model ids — so the two-sided freeform policy, not catalog
 * membership, decides whether an unlisted id exists here.
 */
const probelessContribution: ResolvedProviderContribution = {
  ...contribution,
  definition: ProviderContributionV1Schema.parse({
    ...definition,
    catalog: {
      source: 'static',
      manualModelPolicy: 'allowed',
      staticModels: [{ id: 'model-a', name: 'Model A', capabilities: { toolRoundTrips: 'supported' } }],
    },
  }),
};

/** The same probe-less Provider with the freeform side the Provider owns closed. */
const probelessCatalogOnlyContribution: ResolvedProviderContribution = {
  ...probelessContribution,
  definition: ProviderContributionV1Schema.parse({
    ...probelessContribution.definition,
    catalog: { ...probelessContribution.definition.catalog, manualModelPolicy: 'catalog-only' },
  }),
};

/**
 * The definitive-rejection phase sees only the cold manifest projection.  It
 * deliberately has no executable provider-binding adapter, DNS evidence, or
 * grant proof to consult before a launch is allowed to activate anything.
 */
function staticPreflightRegistry(
  providersByContributionKey: ReadonlyMap<string, ResolvedProviderContribution> =
    registry.providersByContributionKey,
  supportsFreeformModelIds = false,
): Pick<ResolvedContributionRegistry, 'agentDefinitionsById' | 'providersByContributionKey'> {
  // Reuse the one lease fixture's cold contributions so the two phases cannot
  // disagree about the Agent's declared provider requirements.  Narrowing to the
  // cold projection is what keeps the executable runtime out of this phase.
  return lease(
    undefined,
    supportsFreeformModelIds,
    undefined,
    providersByContributionKey,
  ).registry.contributes;
}

function definitiveSelection(modelId = 'model-a') {
  return {
    agentTargetKey: 'agent:happier.agent.codex/codex',
    providerConnectionId: connectionId,
    modelId,
  };
}

describe('provider spawn authorization resolver', () => {
  it('uses a bound optional key for an SDK that requires authentication', () => {
    const optionalDefinition = ProviderContributionV1Schema.parse({
      ...definition, credential: { ...definition.credential, required: false },
    });
    const optionalRegistry = { providersByContributionKey: new Map([[canonicalContributionKey, {
      ...contribution, definition: optionalDefinition,
    }]]) };
    const bound = grantedSettings(optionalRegistry);
    const authorize = (providerSettings: ProviderSettingsV1) => resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: { v: 1, updatedAt: 1, ref: {
        agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'model-a',
      } },
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex',
      accountSettings: accountSettings(providerSettings), providerSettings, registry: optionalRegistry,
      dnsEvidenceByEndpointUrl: dns, lease: lease(),
    }));

    expect(authorize(bound)).toMatchObject({ ok: true, authorization: {
      credentialReference: { kind: 'apiKey', secretId: 'secret-a' },
      binding: { endpoint: { protocol: 'openai-responses' } },
    } });
    expect(authorize({ ...bound, secretBindingsByConnectionId: {} })).toMatchObject({ ok: false });
    expect(authorize({ ...bound, secretBindingsByConnectionId: {
      [connectionId]: { byMachineId: { 'machine-b': { apiKey: 'secret-a' } } },
    } })).toMatchObject({ ok: false });
    expect(authorize({ ...bound, secretBindingsByConnectionId: {
      [connectionId]: { account: { apiKey: 'missing-key' } },
    } })).toMatchObject({ ok: false, error: { code: 'provider_secret_missing' } });
  });

  it.each(['selected', 'unrelated', 'named-private Machine', 'legacy Account', 'legacy Machine', 'different Account', 'cancelled',
    'companions', 'companions different Account', 'companions cancelled',
    'companions missing', 'companions unused revoked'] as const)('keeps captured admission and refuses withdrawn custody during the Home secret read: %s', async renamed => {
    const companions = renamed.startsWith('companions');
    const providerRegistry = companions ? { providersByContributionKey: new Map([[canonicalContributionKey, {
      ...contribution, definition: ProviderContributionV1Schema.parse({ ...definition,
        ...(renamed.endsWith('unused revoked') ? { endpointTemplates: [...definition.endpointTemplates,
          { ...definition.endpointTemplates[0]!, id: 'unused-family', protocol: 'anthropic' }] } : {}),
        credential: { ...definition.credential, transports: [...definition.credential!.transports.map(transport => ({ ...transport,
          additionalCredentials: [{ slotId: 'upstreamKey', destination: { kind: 'httpHeader', name: 'x-api-key', format: 'raw' } }],
        })), ...(renamed.endsWith('unused revoked') ? [{ id: 'unused-family', protocols: ['anthropic'], uses: ['runtime'],
          destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
          additionalCredentials: [{ slotId: 'unusedKey', destination: { kind: 'httpHeader', name: 'x-unused-key', format: 'raw' } }],
        }] : [])] },
      }),
    }]]) } : registry;
    const token = 'rename-during-provider-admission';
    const resourceId = 'provider-admission-key';
    const ref = formatSharedSavedSecretRefV1(resourceId);
    const otherId = ProviderConnectionIdSchema.parse('pc_other');
    let settings = ProviderSettingsV1Schema.parse({ ...grantedSettings(providerRegistry),
      connections: [...grantedSettings(providerRegistry).connections, { ...grantedSettings(providerRegistry).connections[0]!,
        id: otherId, role: 'named', displayName: 'Other gateway', displayNameMode: 'custom' }],
      secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: ref,
        ...(companions ? { upstreamKey: formatSharedSavedSecretRefV1('provider-companion-key') } : {}),
        ...(renamed.endsWith('unused revoked') ? { unusedKey: formatSharedSavedSecretRefV1('revoked-unused-key') } : {}) } } },
    });
    if (renamed === 'legacy Account') {
      const resolved = resolveProviderConnectionForMachine({ connectionId, machineId: 'machine-a', providerSettings: settings,
        registry, dnsEvidenceByEndpointUrl: dns });
      if (resolved.status !== 'resolved') throw new Error('Expected configured legacy Account source');
      settings = ProviderSettingsV1Schema.parse({ ...settings, accountGrants: [{ ...settings.accountGrants[0]!,
        connectionSecurityFingerprint: resolved.record.legacyGrantFingerprints!.connectionSecurityFingerprint,
      }] });
    }
    if (renamed === 'named-private Machine' || renamed === 'legacy Machine') {
      const resolved = resolveProviderConnectionForMachine({ connectionId, machineId: 'machine-a', providerSettings: settings,
        registry, dnsEvidenceByEndpointUrl: new Map([['https://gateway.example/v1', ['10.0.0.1']]]) });
      if (resolved.status !== 'resolved') throw new Error('Expected named-private source configuration');
      settings = ProviderSettingsV1Schema.parse({ ...settings, accountGrants: [], machineGrants: [{ v: 1,
        connectionId, machineId: 'machine-a', confirmedAt: 1,
        connectionSecurityFingerprint: renamed === 'legacy Machine'
          ? resolved.record.legacyGrantFingerprints!.connectionSecurityFingerprint : resolved.record.connectionSecurityFingerprint,
        endpointSetFingerprint: renamed === 'legacy Machine'
          ? resolved.record.legacyGrantFingerprints!.endpointSetFingerprint : resolved.record.endpointSetFingerprint,
      }] });
    }
    const initial: ActiveAccountSettingsSnapshot = { source: 'network', settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [key], scopeKey: resolveAccountSettingsScopeKey({ token: token }),
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(settings).catalog } };
    setActiveAccountSettingsSnapshot(initial);
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue({ token, encryption: null });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(
      FeaturesResponseSchema.parse({ features: { teams: { enabled: true } }, capabilities: {} })))));
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const secretReads = vi.spyOn(axios, 'get').mockImplementation(async (_url, config) => {
      const params: unknown = config?.params;
      const resourceIds = isRecord(params) ? params.resourceIds : undefined;
      if (!Array.isArray(resourceIds) || !resourceIds.every(value => typeof value === 'string')) {
        throw new Error('Expected a finite selected Saved Secret material request');
      }
      const selectedResourceIds = new Set<string>(resourceIds);
      enter(); await held;
      const resources = [{ resourceId, encryptionMode: 'plain', recipientEnvelope: null,
        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
          content: { v: 1, name: 'Provider key', kind: 'apiKey', value: 'admitted-provider-value' } }),
        entry: { ref, source: 'shared_resource', relationship: 'recipient', name: 'Provider key', kind: 'apiKey',
          ownerAccountId: 'owner', revision: 1, materialStatus: 'ready',
          capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
      }, ...(companions && !renamed.endsWith('missing') ? [{ resourceId: 'provider-companion-key', encryptionMode: 'plain', recipientEnvelope: null,
        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'provider-companion-key', mode: 'plain',
          content: { v: 1, name: 'Companion key', kind: 'apiKey', value: 'admitted-companion-value' } }),
        entry: { ref: formatSharedSavedSecretRefV1('provider-companion-key'), source: 'shared_resource', relationship: 'recipient',
          name: 'Companion key', kind: 'apiKey', ownerAccountId: 'owner', revision: 1, materialStatus: 'ready',
          capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
      }] : [])];
      return { status: 200, data: { resources: resources.filter(row => selectedResourceIds.has(row.resourceId)) } };
    });
    const expectSelectedMaterialsAcquiredOnce = () => {
      const requestedResourceIds = secretReads.mock.calls.flatMap(([, config]) => {
        const params: unknown = config?.params;
        return isRecord(params) && Array.isArray(params.resourceIds) ? params.resourceIds : [];
      });
      expect(requestedResourceIds.sort()).toEqual([
        resourceId,
        ...(companions ? ['provider-companion-key'] : []),
      ].sort());
    };
    // These spies observe the real admission and model owner; no internal result is replaced.
    const transportSelections = vi.spyOn(bindingCompatibility, 'selectProviderRuntimeCredentialTransportV1');
    const projections = vi.spyOn(runtimeCatalog, 'resolveProviderRuntimeCatalogSelectionObservation');
    const resolveAddresses = vi.fn(async () => renamed === 'named-private Machine' || renamed === 'legacy Machine' ? ['10.0.0.1'] : ['1.1.1.1']);
    const cancellation = new AbortController();
    const runtimeLease = lease(undefined, true, undefined, providerRegistry.providersByContributionKey,
      false, undefined, false, companions ? { supportsNoAuth: false, supportsAdditionalCredentials: true,
        apiKeyTransports: [{ protocol: 'openai-responses', destination: { kind: 'httpHeader', names: 'anyValidated', formats: ['bearer', 'raw'] } }],
      } : undefined);
    const pending = createRuntimeProviderSpawnAuthorizationAttempt({
      selection: { v: 1, updatedAt: 1, ref: definitiveSelection() }, machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex', lease: runtimeLease,
      getAccountSettingsSnapshot: getActiveAccountSettingsSnapshot, resolveAddresses, signal: cancellation.signal,
      materializationBaseDir: '/unused', sessionId: 'rename-during-start',
    });
    let result: Awaited<typeof pending> | undefined;
    try {
      await entered;
      if (renamed.endsWith('cancelled')) {
        cancellation.abort();
        await expect(pending).rejects.toMatchObject({ name: 'ProviderOperationAbandonedError', reason: 'cancelled' });
        return;
      }
      if (renamed.endsWith('different Account')) {
        setActiveAccountSettingsSnapshot({ ...initial, scopeKey: 'different-account' });
        release();
        result = await pending;
        expect(result).toMatchObject({ ok: false });
        return;
      }
      const changed = ProviderSettingsV1Schema.parse({ ...settings, connections: settings.connections.map(connection =>
        connection.id === (renamed === 'selected' ? connectionId : otherId)
          ? { ...connection, displayName: 'Renamed gateway', displayNameMode: 'custom', revision: connection.revision + 1,
            updatedAt: connection.updatedAt + 1 } : connection) });
      setActiveAccountSettingsSnapshot({ ...initial, settingsVersion: 2,
        providerConnectionsCatalog: { status: 'ready', revision: 2, catalog: splitProviderSettingsV1(changed).catalog } });
      release();
      result = await pending;
      if (renamed.endsWith('missing')) {
        expect(result).toMatchObject({ ok: false, error: { code: 'provider_secret_missing' } });
        expectSelectedMaterialsAcquiredOnce();
        return;
      }
      expect(result, result.ok ? undefined : JSON.stringify(result.error)).toMatchObject({ ok: true });
      if (!result.ok || !('materializeAfterHooks' in result.attempt)) throw new Error('Expected admitted external start');
      const materialized = await result.attempt.materializeAfterHooks();
      expect(materialized.ok ? null : materialized.error).toBeNull();
      if (materialized.ok && companions) {
        expect(runtimeLease.registry.agentRuntimesByAgentId.get('codex')?.providerBinding?.materialize)
          .toHaveBeenCalledWith(expect.objectContaining({ credential: expect.objectContaining({
            value: 'admitted-provider-value', additionalCredentials: [{ slotId: 'upstreamKey', value: 'admitted-companion-value' }],
          }) }));
        expect(materialized.redactionLease.redact('admitted-provider-value admitted-companion-value'))
          .not.toMatch(/admitted-(?:provider|companion)-value/u);
      }
      expect(await result.attempt.revalidateBeforeCommit()).toEqual({ ok: true });
      expect(transportSelections).toHaveBeenCalledTimes(1);
      expect(projections).toHaveBeenCalledTimes(1);
      if (renamed === 'legacy Machine') expect(resolveAddresses).toHaveBeenCalledTimes(1);
      else expect(resolveAddresses).not.toHaveBeenCalled();
      expectSelectedMaterialsAcquiredOnce();
    } finally {
      release();
      const settled = result ?? await pending.catch(() => undefined);
      if (settled?.ok) settled.attempt.cleanupOnFailure();
    }
  });

  it('starts an experimental model the person chose without any stored confirmation', () => {
    const experimentalDefinition = ProviderContributionV1Schema.parse({ ...definition, compatibilityOverrides: [] });
    const providersByContributionKey = new Map([[canonicalContributionKey, { ...contribution, definition: experimentalDefinition }]]);
    const experimentalRegistry = { providersByContributionKey };
    const settings = grantedSettings(experimentalRegistry);
    const resolution = resolveProviderConnectionForMachine({ connectionId, machineId: 'machine-a',
      providerSettings: settings, registry: experimentalRegistry, dnsEvidenceByEndpointUrl: dns });
    if (resolution.status !== 'resolved') throw new Error('Expected current experimental source');
    const model = { id: 'model-a', name: 'Model A', capabilities: { toolRoundTrips: 'supported' as const } };
    const compatibility = resolveProviderModelCompatibility({ record: resolution.record, providerSettings: settings,
      agentTargetKey: 'agent:happier.agent.codex/codex', support: agentProviderSupport(), adapterVersion: 3, model });
    if (compatibility.result.status !== 'experimental') throw new Error('Expected experimental source pairing');
    const input = { selection: { v: 1 as const, ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId,
      modelId: model.id }, updatedAt: 1 }, machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex', accountSettings: accountSettings(settings), providerSettings: settings,
      registry: experimentalRegistry, dnsEvidenceByEndpointUrl: dns,
      lease: lease(undefined, true, 'restart_session', providersByContributionKey) };
    for (const source of [{}, { teamCredentialResource: { resourceId: 'team-resource', resourceRevision: 1 } }]) {
      expect(resolveProviderSpawnAuthorization(withSavedSecretMaterializer({ ...input, ...source }))).toMatchObject({ ok: true,
        authorization: { ticket: { connectionId, machineId: 'machine-a' }, binding: { selection: { model: { id: 'model-a' } } } } });
    }
  });

  const executableRegistries: ResolvedExecutablePluginRuntimeRegistry[] = [];

  it.each(['activation', 'unchanged', 'native-refusal'] as const)('settles custom source admission across %s at the canonical owner', async phase => {
    const token = 'fresh-source-account';
    const template = normalizeCustomProviderTemplateV1({ name: 'Custom gateway', protocol: 'openai-responses',
      baseUrl: 'https://gateway.example/v1', credentialStyle: 'bearer', catalog: 'manual' });
    const makeSettings = (changed: boolean) => {
      const currentTemplate = changed && phase === 'activation' ? { ...template, credential: { ...template.credential!,
        transports: [...template.credential!.transports, { ...template.credential!.transports[0]!, id: 'other',
          destination: { kind: 'httpHeader' as const, name: 'x-other-key', format: 'bearer' as const } }] } } : template;
      const base = ProviderSettingsV1Schema.parse({ ...providerSettings(), connections: [{ ...providerSettings().connections[0]!,
        role: 'named', displayNameMode: 'custom', revision: changed ? 8 : 7,
        source: phase === 'native-refusal' ? { kind: 'contribution', contributionKey: canonicalContributionKey }
          : { kind: 'custom', template: currentTemplate } }],
        secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: 'happier:shared-secret:v1:source-resource' } } } });
      const resolution = resolveProviderConnectionForMachine({ connectionId, machineId: 'machine-a',
        providerSettings: base, registry, dnsEvidenceByEndpointUrl: dns });
      if (resolution.status !== 'resolved') throw new Error('Expected resolved custom fixture');
      return ProviderSettingsV1Schema.parse({ ...base, accountGrants: [{ v: 1, connectionId,
        connectionSecurityFingerprint: resolution.record.connectionSecurityFingerprint, confirmedAt: 1 }] });
    };
    const before = makeSettings(false);
    const after = makeSettings(true);
    const snapshot = (settings: ProviderSettingsV1, revision: number): ActiveAccountSettingsSnapshot => ({ source: 'network',
      settings: AccountSettingsSchema.parse({}), settingsVersion: revision, loadedAtMs: revision,
      settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: token }),
      providerConnectionsCatalog: { status: 'ready', revision, catalog: splitProviderSettingsV1(settings).catalog } });
    setActiveAccountSettingsSnapshot(snapshot(before, 1));
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue({ token, encryption: null });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(
      FeaturesResponseSchema.parse({ features: { teams: { enabled: true } }, capabilities: {} })))));
    // PL31 adjudication accepts one Home catalog read after an activation-window
    // change. Valid material lets the canonical owner decide the changed pairing.
    const materials = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { resources: phase !== 'unchanged' ? [{
      resourceId: 'source-resource', encryptionMode: 'plain', recipientEnvelope: null,
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'source-resource', mode: 'plain',
        content: phase === 'native-refusal'
          ? { v: 2, name: 'Source key', kind: 'apiKey', source: { kind: 'external',
            contribution: { pluginId: 'acme.vault', localId: 'vault' }, account: 'owner', reference: 'vault/key' } }
          : { v: 1, name: 'Source key', kind: 'apiKey', value: 'fixture-source-key' } }),
      entry: { ref: 'happier:shared-secret:v1:source-resource', source: 'shared_resource', relationship: phase === 'native-refusal' ? 'owner' : 'recipient',
        name: 'Source key', kind: 'apiKey', ownerAccountId: 'owner', revision: 1, materialStatus: 'ready',
        capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
    }] : [] } });
    let reads = 0;
    const runtimeLease = lease(undefined, true, undefined, undefined, false, undefined, false, { supportsNoAuth: false,
      apiKeyTransports: [{ protocol: 'openai-responses', destination: { kind: 'httpHeader', names: 'anyValidated', formats: ['bearer'] } }] });
    const pending = createRuntimeProviderSpawnAuthorizationAttempt({
      selection: { v: 1, updatedAt: 1, ref: definitiveSelection() }, machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex', lease: runtimeLease,
      ...(phase === 'native-refusal' ? { savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({
        snapshot: snapshot(before, 1), credentials: { token, encryption: null },
        serverHttpBaseUrl: 'https://native-refusal.example', isCurrent: async () => true,
        machineAdmission: { actorAccountId: 'member', custodianAccountId: 'owner', role: 'use' },
      }) } : {}),
      getAccountSettingsSnapshot: () => {
        const value = getActiveAccountSettingsSnapshot();
        // The second read supplies the cold check; the real activation await then yields.
        if (++reads === 2 && phase === 'activation') queueMicrotask(() => setActiveAccountSettingsSnapshot(snapshot(after, 2)));
        return value;
      },
      resolveAddresses: async () => {
        return ['1.1.1.1'];
      }, materializationBaseDir: '/unused', sessionId: 'fresh-source',
    });
    if (phase === 'activation') {
      await expect(pending).rejects.toMatchObject({ name: 'ProviderCredentialTransportAmbiguityErrorV1' });
    } else if (phase === 'native-refusal') {
      await expect(pending).resolves.toMatchObject({ ok: false, error: {
        code: 'provider_secret_missing', connectionId, machineId: 'machine-a', savedSecretReason: 'reference_forbidden',
      } });
    } else {
      await expect(pending).resolves.toMatchObject({ ok: false, error: { code: 'provider_secret_missing' } });
    }
    expect(materials).toHaveBeenCalledTimes(1);
  });

  afterEach(async () => {
    await Promise.all(executableRegistries.splice(0).map(async (registry) => {
      await registry.dispose();
    }));
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetActiveAccountSettingsSnapshotForTests();
  });

  it.each(['no Profile', 'Provider-only shared binding', 'ambiguous transport', 'unused ambiguous family'])(
    'refuses a newly revoked shared Provider credential at launch with %s and no AccountChange', async (profileCase) => {
      const token = 'provider-admission-account';
      const resourceId = 'provider-admission-resource';
      const ref = `happier:shared-secret:v1:${resourceId}`;
      const unusedFamily = profileCase === 'unused ambiguous family';
      const providersByContributionKey = profileCase === 'ambiguous transport' || unusedFamily
        ? new Map([[canonicalContributionKey, { ...contribution, definition: ProviderContributionV1Schema.parse({
          ...(unusedFamily ? { ...definition, endpointTemplates: [...definition.endpointTemplates,
            { ...definition.endpointTemplates[0]!, id: 'anthropic', protocol: 'anthropic', modelIdPattern: '^anthropic/' }] } : definition),
          credential: { ...definition.credential, transports: [...definition.credential!.transports,
            ...(unusedFamily ? [{ id: 'anthropic-primary', protocols: ['anthropic'], uses: ['runtime'],
              destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } }] : []),
            { id: 'second', protocols: [unusedFamily ? 'anthropic' : 'openai-responses'], uses: ['runtime'],
              destination: { kind: 'httpHeader', name: 'x-other-key', format: 'bearer' } }] },
        }) }]]) : registry.providersByContributionKey;
      const runtimeLease = lease(undefined, true, undefined, providersByContributionKey, false, undefined, false,
        profileCase === 'ambiguous transport' || unusedFamily ? { supportsNoAuth: false,
          apiKeyTransports: (unusedFamily ? ['openai-responses', 'anthropic'] as const : ['openai-responses'] as const).map((protocol): AgentProviderRequirementsV1['credentialSupport']['apiKeyTransports'][number] => ({ protocol,
            destination: { kind: 'httpHeader', names: 'anyValidated', formats: ['bearer'] } })) } : undefined,
        unusedFamily ? ['openai-responses', 'anthropic'] : undefined);
      const providerSettings = ProviderSettingsV1Schema.parse({
        ...grantedSettings({ providersByContributionKey }), secretBindingsByConnectionId: { pc_gateway: { account: { apiKey: ref } } },
      });
      const settings = AccountSettingsSchema.parse({
        providerDefaultModelSelectionsByAgentTargetKeyV1: providerSettings.defaultsByAgentTargetKey,
        // An unrelated Profile contributes no shared refs. Provider admission
        // must own its credential independently of Profile selection.
        ...(profileCase === 'Provider-only shared binding'
          ? { secretBindingsByProfileId: { unrelated: { OTHER_KEY: 'personal-other' } } }
          : {}),
      });
      setActiveAccountSettingsSnapshot({
        source: 'network', settings, settingsVersion: 1, loadedAtMs: 1,
        providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(providerSettings).catalog },
        settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: token }),
      });
      const features = FeaturesResponseSchema.parse({ features: { teams: { enabled: true } }, capabilities: {} });
      vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue({ token, encryption: null });
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(features))));
      const materialResponse = (revision: number, value: string) => ({
        status: 200, data: { resources: [{
          resourceId, encryptionMode: 'plain', recipientEnvelope: null,
          storedContent: sealSavedSecretResourceStoredContentV1({
            resourceId, mode: 'plain', content: { v: 1, name: 'Provider key', kind: 'apiKey', value },
          }),
          entry: {
            ref, source: 'shared_resource', relationship: 'recipient', name: 'Provider key', kind: 'apiKey',
            ownerAccountId: 'owner', revision, materialStatus: 'ready',
            capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false },
          },
        }] },
      });
      const get = vi.spyOn(axios, 'get').mockResolvedValue(materialResponse(1, 'revoked-value'));
      await hydrateSavedSecretCatalog({ token });
      expect(getActiveAccountSettingsSnapshot()?.savedSecretResources).toMatchObject([{ resourceId, revision: 1 }]);
      get.mockClear();
      get.mockResolvedValue({ status: 200, data: { resources: [] } });

      const admit = () => createRuntimeProviderSpawnAuthorizationAttempt({
        selection: { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'model-a' } },
        machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex', lease: runtimeLease,
        getAccountSettingsSnapshot: getActiveAccountSettingsSnapshot,
        resolveAddresses: async () => ['1.1.1.1'], materializationBaseDir: '/unused', sessionId: 'shared-admission',
      });
      if (profileCase === 'ambiguous transport') {
        const result = await admit().catch(() => null);
        expect(get).not.toHaveBeenCalled();
        expect(result).toMatchObject({ ok: false, error: { code: 'provider_incompatible_with_agent' } });
        return;
      }
      const result = await admit();
      expect(result).toMatchObject({ ok: false, error: { code: 'provider_secret_missing' } });
      expect(getActiveAccountSettingsSnapshot()?.savedSecretResources).toEqual([]);
      expect(get).toHaveBeenCalledTimes(1);

      get.mockResolvedValue(materialResponse(2, 'restored-value'));
      const restored = await admit();
      expect(restored.ok).toBe(true);
      if (!restored.ok) throw new Error('Expected restored Provider admission');
      expect(restored.attempt.authorization.ticket.selectedSecretBindingId).toBe(ref);
      expect(get).toHaveBeenCalledTimes(2);
      get.mockResolvedValue(materialResponse(3, 'rotated-value'));
      const rotated = await admit();
      expect(rotated.ok).toBe(true);
      if (!rotated.ok) throw new Error('Expected rotated Provider admission');
      expect(rotated.attempt.authorization.ticket.selectedSecretRecordFingerprint)
        .not.toBe(restored.attempt.authorization.ticket.selectedSecretRecordFingerprint);
      // Each attempt keeps its admitted material; a later admission cannot
      // silently replace it or withdraw already-admitted work.
      await expect(restored.attempt.revalidateBeforeEffect()).resolves.toEqual({ ok: true });
      await expect(rotated.attempt.revalidateBeforeEffect()).resolves.toEqual({ ok: true });
      expect(get).toHaveBeenCalledTimes(3);
    },
  );

  describe('definitive pre-launch rejection', () => {
    it.each([
      { source: 'native', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'native/model' },
      { source: 'team_resource', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team/model',
        resourceId: 'resource-1', teamId: 'team-1', expectedResourceRevision: 7, deliveryMode: 'brokered' },
    ])('leaves $source admission with its source owner', selection => {
      expect(resolveProviderSpawnDefinitiveRejection({ selection,
        agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex',
        providerSettings: ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1 }),
        registry: staticPreflightRegistry(),
      })).toEqual({ ok: true });
    });

    it('checks a source-aware Account ref against its Account catalog', () => {
      expect(resolveProviderSpawnDefinitiveRejection({
        selection: { ...definitiveSelection(), source: 'account_provider_connection' },
        agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex',
        providerSettings: ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1 }),
        registry: staticPreflightRegistry(),
      })).toMatchObject({ ok: false, error: { code: 'provider_connection_not_found' } });
    });

    it.each([
      ['missing', ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1 })],
      ['deleted', ProviderSettingsV1Schema.parse({
        ...DEFAULT_PROVIDER_SETTINGS_V1,
        connectionTombstones: [{
          v: 1,
          id: connectionId,
          contributionKey,
          lastDisplayName: 'Gateway',
          deletedAt: 1,
        }],
      })],
    ] as const)('rejects a %s Provider connection before activation', (_kind, settings) => {
      const result = resolveProviderSpawnDefinitiveRejection({
        selection: definitiveSelection(),
        agentTargetKey: 'agent:happier.agent.codex/codex',
        agentId: 'codex',
        providerSettings: settings,
        registry: staticPreflightRegistry(),
      });

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'provider_connection_not_found' },
      });
    });

    it('rejects a catalog-invalid model without consulting grant or runtime state', () => {
      const result = resolveProviderSpawnDefinitiveRejection({
        selection: definitiveSelection('not-in-the-static-catalog'),
        agentTargetKey: 'agent:happier.agent.codex/codex',
        agentId: 'codex',
        providerSettings: providerSettings(),
        // The Agent refuses ids it cannot verify against a catalog, so the
        // two-sided freeform policy is closed and membership is decisive.
        registry: staticPreflightRegistry(
          new Map([[canonicalContributionKey, probelessContribution]]),
        ),
      });

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'provider_model_not_found' },
      });
    });

    // The cold phase must not become a second, stricter answer to the question
    // the picker already asked. A Provider allowing manual ids plus an Agent
    // accepting unverifiable ids makes an unlisted id a real selection, and the
    // picker offers exactly that entry for static Providers such as Z.AI.
    it('admits an unlisted model id the two-sided freeform policy makes real', () => {
      const result = resolveProviderSpawnDefinitiveRejection({
        selection: definitiveSelection('glm-5.3-preview'),
        agentTargetKey: 'agent:happier.agent.codex/codex',
        agentId: 'codex',
        providerSettings: providerSettings(),
        registry: staticPreflightRegistry(
          new Map([[canonicalContributionKey, probelessContribution]]),
          true,
        ),
      });

      expect(result).toEqual({ ok: true });
    });

    it('rejects an unlisted model id when the Provider refuses manual ids', () => {
      const result = resolveProviderSpawnDefinitiveRejection({
        selection: definitiveSelection('glm-5.3-preview'),
        agentTargetKey: 'agent:happier.agent.codex/codex',
        agentId: 'codex',
        providerSettings: providerSettings(),
        registry: staticPreflightRegistry(
          new Map([[canonicalContributionKey, probelessCatalogOnlyContribution]]),
          true,
        ),
      });

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'provider_model_not_found' },
      });
    });

    it('admits a configured manual model of a probe-less Provider', () => {
      const settings = ProviderSettingsV1Schema.parse({
        ...providerSettings(),
        manualModelsByConnectionId: {
          [connectionId]: [{ id: 'manual-only', name: 'Manual Only', addedAt: 2 }],
        },
      });
      const result = resolveProviderSpawnDefinitiveRejection({
        selection: definitiveSelection('manual-only'),
        agentTargetKey: 'agent:happier.agent.codex/codex',
        agentId: 'codex',
        providerSettings: settings,
        registry: staticPreflightRegistry(
          new Map([[canonicalContributionKey, probelessContribution]]),
        ),
      });

      expect(result).toEqual({ ok: true });
    });

    it('keeps an unlisted model of a probe-capable Provider eligible for the launch owner', () => {
      const result = resolveProviderSpawnDefinitiveRejection({
        selection: definitiveSelection('probe-only'),
        agentTargetKey: 'agent:happier.agent.codex/codex',
        agentId: 'codex',
        providerSettings: providerSettings(),
        // The Gateway declares a catalog probe, so its live catalog can report a
        // model the manifest never listed.  Even with the two-sided freeform
        // policy refused, this cold phase has proven nothing about that id.
        registry: staticPreflightRegistry(),
      });

      expect(result).toEqual({ ok: true });
    });

    it('refuses a probed connection of a kind the Agent does not speak as incompatible, not as unreachable', () => {
      const claudeOnly: ResolvedProviderContribution = { ...contribution, definition: ProviderContributionV1Schema.parse({
        ...definition, compatibilityOverrides: [],
        endpointTemplates: [{ ...definition.endpointTemplates[0]!, id: 'claude', protocol: 'anthropic' }],
        credential: { kind: 'apiKey', required: true, transports: [{ id: 'key', protocols: ['anthropic'], uses: ['probe', 'runtime'],
          destination: { kind: 'httpHeader', name: 'x-api-key', format: 'raw' } }] },
        catalog: { ...definition.catalog, probes: [{ endpointTemplateId: 'claude', path: '/models', parser: 'anthropic-models' }] },
      }) };
      expect(resolveProviderSpawnDefinitiveRejection({
        selection: definitiveSelection('probe-only'), agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex',
        providerSettings: providerSettings(),
        registry: staticPreflightRegistry(new Map([[canonicalContributionKey, claudeOnly]])),
      })).toMatchObject({ ok: false, error: { code: 'provider_incompatible_with_agent', action: 'choose_connection', connectionId } });
    });

    it('refuses a probed connection whose key format the Agent cannot send for that, not as unreachable', () => {
      const basicKey: ResolvedProviderContribution = { ...contribution, definition: ProviderContributionV1Schema.parse({
        ...definition, compatibilityOverrides: [],
        endpointTemplates: [{ ...definition.endpointTemplates[0]!, id: 'responses', protocol: 'openai-responses' }],
        credential: { kind: 'apiKey', required: true, transports: [{ id: 'key', protocols: ['openai-responses'], uses: ['probe', 'runtime'],
          destination: { kind: 'httpHeader', name: 'x-api-key', format: 'raw' } }] },
        catalog: { ...definition.catalog, probes: [{ endpointTemplateId: 'responses', path: '/models', parser: 'openai-models' }] },
      }) };
      expect(resolveProviderSpawnDefinitiveRejection({
        selection: definitiveSelection('probe-only'), agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex',
        providerSettings: providerSettings(),
        registry: staticPreflightRegistry(new Map([[canonicalContributionKey, basicKey]])),
      })).toMatchObject({ ok: false, error: { code: 'provider_credential_transport_unavailable', connectionId } });
    });

    it('keeps a static catalog model eligible when authorization is deferred', () => {
      const result = resolveProviderSpawnDefinitiveRejection({
        selection: definitiveSelection(),
        agentTargetKey: 'agent:happier.agent.codex/codex',
        agentId: 'codex',
        providerSettings: providerSettings(),
        registry: staticPreflightRegistry(),
      });

      expect(result).toEqual({ ok: true });
    });
  });

  it('preserves exact Ollama catalog capabilities through authorization and Codex materialization', async () => {
    const ollamaContributionKey = 'happier.provider.ollama/ollama';
    const ollamaConnectionId = ProviderConnectionIdSchema.parse('pc_ollama');
    const runtimeRegistry = await resolveExecutablePluginRuntimeRegistry({
      pluginIds: ['happier.agent.codex', 'happier.provider.ollama'],
      resolveDevelopmentSourceAuthority: ({ pluginId, rootPath }) => ({
        kind: 'development',
        registeredRootId: `provider-spawn-fixture:${pluginId}`,
        canonicalRoot: rootPath,
        observedRevision: 1,
      }),
    });
    executableRegistries.push(runtimeRegistry);
    const ollamaRegistry = {
      providersByContributionKey:
        runtimeRegistry.contributes.providersByContributionKey ?? new Map(),
    };
    const ollamaContribution =
      ollamaRegistry.providersByContributionKey.get(ollamaContributionKey);
    if (
      !ollamaContribution
      || ollamaContribution.provenance !== 'first_party'
      || ollamaContribution.source.kind !== 'bundled'
    ) {
      throw new Error('Expected the bundled Ollama Provider contribution');
    }
    const activation = await runtimeRegistry.activateContributionsOnDemand([{
      pluginId: 'happier.agent.codex',
      family: 'agents',
      localId: 'codex',
    }]);
    expect(activation).toEqual([{
      pluginId: 'happier.agent.codex',
      diagnostics: [],
    }]);
    const codexDefinition =
      runtimeRegistry.contributes.agentDefinitionsById.get('codex');
    const codexBinding =
      runtimeRegistry.agentRuntimesByAgentId.get('codex')?.providerBinding;
    if (!codexDefinition?.definition.providerRequirements || !codexBinding) {
      throw new Error('Expected the activated Codex Provider binding');
    }
    const initialSettings = ProviderSettingsV1Schema.parse({
      ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: [{
        v: 1,
        id: ollamaConnectionId,
        source: {
          kind: 'contribution',
          contributionKey: ollamaContributionKey,
        },
        role: 'default',
        displayName: 'Ollama',
        displayNameMode: 'automatic',
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
      }],
    });
    const localCandidateUrlsByConnectionId = new Map([
      [ollamaConnectionId, new Map([
        ['ollama-native', 'http://localhost:11434'],
        ['ollama-openai-chat', 'http://localhost:11434/v1'],
        ['ollama-openai-responses', 'http://localhost:11434/v1'],
      ])],
    ]);
    const dnsEvidence = await collectProviderConnectionDnsEvidence({
      connectionId: ollamaConnectionId,
      machineId: 'machine-a',
      providerSettings: initialSettings,
      registry: ollamaRegistry,
      resolveAddresses: async () => ['127.0.0.1'],
      lifetime: { wallDeadlineAtMs: Date.now() + 60_000 },
    });
    const ungranted = resolveProviderConnectionForMachine({
      connectionId: ollamaConnectionId,
      machineId: 'machine-a',
      providerSettings: initialSettings,
      registry: ollamaRegistry,
      dnsEvidenceByEndpointUrl: dnsEvidence,
      localCandidateUrlsByConnectionId,
    });
    if (ungranted.status !== 'resolved') {
      throw new Error(`Expected the Ollama connection to resolve, received ${JSON.stringify(ungranted)}`);
    }
    const grantedSettings = ProviderSettingsV1Schema.parse({
      ...initialSettings,
      machineGrants: [{
        v: 1,
        connectionId: ollamaConnectionId,
        machineId: 'machine-a',
        endpointSetFingerprint: ungranted.record.endpointSetFingerprint,
        connectionSecurityFingerprint:
          ungranted.record.connectionSecurityFingerprint,
        confirmedAt: 1,
      }],
    });
    const resolved = resolveProviderConnectionForMachine({
      connectionId: ollamaConnectionId,
      machineId: 'machine-a',
      providerSettings: grantedSettings,
      registry: ollamaRegistry,
      dnsEvidenceByEndpointUrl: dnsEvidence,
      localCandidateUrlsByConnectionId,
    });
    if (resolved.status !== 'resolved' || !resolved.record.authorization.authorized) {
      throw new Error('Expected the Ollama connection to be authorized');
    }
    const catalog = ollamaContribution.definition.catalog;
    if (!('probes' in catalog)) throw new Error('Expected an Ollama probe catalog');
    const catalogFallback =
      ollamaContribution.definition.discovery?.catalogFallback;
    if (!catalogFallback) throw new Error('Expected the Ollama catalog fallback');
    const catalogFingerprint = createProviderCatalogRefreshFingerprint({
      endpoints: resolved.record.endpoints,
      probes: catalog.probes,
      catalogFallback,
    });
    const currentAuthorization =
      createProviderObservationAuthorizationFingerprintV1({
        accountSettingsScopeKey: 'account-a',
        selectedSecretBindingId: null,
        selectedSecretRecordFingerprint: null,
        credential: null,
      });
    const model = {
      id: 'qwen2.5-coder:7b',
      name: 'qwen2.5-coder:7b',
      capabilities: {
        toolRoundTrips: 'supported' as const,
        reasoningControls: 'unsupported' as const,
      },
    };
    const compatibility = resolveProviderModelCompatibility({
      record: resolved.record,
      providerSettings: grantedSettings,
      agentTargetKey: 'agent:happier.agent.codex/codex',
      support: codexDefinition.definition.providerRequirements,
      adapterVersion: codexBinding.adapterVersion,
      model,
    });
    if (compatibility.result.status !== 'experimental') {
      throw new Error('Expected an experimental Ollama/Codex binding');
    }
    const runtimeState = ProviderRuntimeStateFileV1Schema.parse({
      v: 1,
      machineId: 'machine-a',
      endpointHealth: [],
      catalogs: [{
        key: {
          machineId: 'machine-a',
          connectionId: ollamaConnectionId,
          catalogFingerprint,
          observationAuthorizationFingerprint: currentAuthorization,
        },
        state: {
          catalogObservationId: 'ollama-current',
          snapshot: {
            models: [model],
            observedAt: 20,
            stale: false,
          },
          staleProbeModels: [],
        },
        lastAccessedAt: 20,
      }],
      modelLoadStates: [],
    });
    const runtimeLease: PluginRuntimeRegistryLease = {
      registry: runtimeRegistry,
      source: 'ephemeral',
      durableRevision: runtimeRegistry.durableRevision ?? -1,
      release: vi.fn(async () => undefined),
    };
    const snapshot: ActiveAccountSettingsSnapshot = {
      source: 'network',
      settings: AccountSettingsSchema.parse({ providerDefaultModelSelectionsByAgentTargetKeyV1: grantedSettings.defaultsByAgentTargetKey }),
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(grantedSettings).catalog },
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: 'account-a',
    };
    const authorize = (state: typeof runtimeState) =>
      createRuntimeProviderSpawnAuthorizationAttempt({
        selection: {
          v: 1,
          updatedAt: 1,
          ref: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: ollamaConnectionId,
            modelId: model.id,
          },
        },
        machineId: 'machine-a',
        agentTargetKey: 'agent:happier.agent.codex/codex',
        agentId: 'codex',
        lease: runtimeLease,
        getAccountSettingsSnapshot: () => snapshot,
        runtimeStateStore: { read: async () => state },
        localCandidateUrlsByConnectionId,
        resolveAddresses: async () => ['127.0.0.1'],
        materializationBaseDir: '/unused',
        sessionId: 'ollama-capabilities',
      });

    const result = await authorize(runtimeState);
    if (!result.ok) {
      throw new Error(`Expected Ollama authorization, received ${result.error.code}`);
    }
    if (!('materializeAfterHooks' in result.attempt)) {
      throw new Error('Expected an external Ollama authorization');
    }
    expect(result.attempt.authorization.binding.selection.model).toEqual(model);
    expect(result.attempt.authorization.sessionBindingMetadata.model).toEqual(model);
    const materialized = await result.attempt.materializeAfterHooks();
    expect(materialized).toMatchObject({
      ok: true,
      materialization: {
        launchMaterialization: {
          engineConfig: {
            config: { model_reasoning_effort: 'none' },
          },
        },
      },
    });
    result.attempt.cleanupOnFailure();

    const mismatchedAuthorization =
      `${currentAuthorization.slice(0, -1)}${currentAuthorization.endsWith('a') ? 'b' : 'a'}` as typeof currentAuthorization;
    const mismatchedState = ProviderRuntimeStateFileV1Schema.parse({
      ...runtimeState,
      catalogs: [{
        ...runtimeState.catalogs[0]!,
        key: {
          ...runtimeState.catalogs[0]!.key,
          observationAuthorizationFingerprint: mismatchedAuthorization,
        },
      }],
    });
    // Another authorization's list isn't evidence: the model starts without the facts it would have added.
    const mismatched = await authorize(mismatchedState);
    if (!mismatched.ok) throw new Error(mismatched.error.code);
    expect(mismatched.attempt.authorization.binding.selection.model.capabilities).toBeUndefined();
    mismatched.attempt.cleanupOnFailure();
  });

  it('uses the selected LM Studio credential in Codex and preserves the plain localhost built-in', async () => {
    const agentTargetKey = 'agent:happier.agent.codex/codex';
    const contributionKey = 'happier.provider.lmstudio/lmstudio';
    const connectionId = ProviderConnectionIdSchema.parse('pc_lmstudio');
    const machineId = 'machine-a';
    const url = 'http://localhost:1234/v1';
    const runtimeRegistry = await resolveExecutablePluginRuntimeRegistry({
      pluginIds: ['happier.agent.codex', 'happier.provider.lmstudio'],
      resolveDevelopmentSourceAuthority: ({ pluginId, rootPath }) => ({
        kind: 'development', registeredRootId: `provider-spawn-fixture:${pluginId}`,
        canonicalRoot: rootPath, observedRevision: 1,
      }),
    });
    executableRegistries.push(runtimeRegistry);
    await runtimeRegistry.activateContributionsOnDemand([
      { pluginId: 'happier.agent.codex', family: 'agents', localId: 'codex' },
    ]);
    const runtimeLease = { ...lease(), registry: runtimeRegistry };
    const registry = { providersByContributionKey: runtimeRegistry.contributes.providersByContributionKey ?? new Map() };
    const initial = ProviderSettingsV1Schema.parse({
      ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: [{
        v: 1, id: connectionId, source: { kind: 'contribution', contributionKey }, role: 'default',
        displayName: 'LM Studio', displayNameMode: 'automatic', revision: 1, createdAt: 1, updatedAt: 1,
      }],
    });
    const localCandidateUrlsByConnectionId = new Map([[connectionId, new Map([
      ['lmstudio-openai-responses', url], ['lmstudio-openai-chat', url], ['lmstudio-anthropic', 'http://localhost:1234'],
    ])]]);
    const dnsEvidenceByEndpointUrl = await collectProviderConnectionDnsEvidence({
      connectionId, machineId, providerSettings: initial, registry,
      resolveAddresses: async () => ['127.0.0.1'],
      lifetime: { wallDeadlineAtMs: Date.now() + 60_000 },
    });
    const connectionInput = { connectionId, machineId, registry, dnsEvidenceByEndpointUrl, localCandidateUrlsByConnectionId };
    const connection = resolveProviderConnectionForMachine({ ...connectionInput, providerSettings: initial });
    if (connection.status !== 'resolved') throw new Error(`Expected LM Studio connection: ${JSON.stringify(connection)}`);
    const plain = ProviderSettingsV1Schema.parse({ ...initial, machineGrants: [{
      v: 1, connectionId, machineId, confirmedAt: 1,
      endpointSetFingerprint: connection.record.endpointSetFingerprint,
      connectionSecurityFingerprint: connection.record.connectionSecurityFingerprint,
    }] });
    const authenticated = ProviderSettingsV1Schema.parse({ ...plain,
      secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: inferenceKeyRef } } },
    });
    const materialize = async (providerSettings: ProviderSettingsV1) => {
      const result = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
        ...connectionInput, agentTargetKey, agentId: 'codex', lease: runtimeLease, providerSettings,
        selection: { v: 1, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: connectionId, modelId: 'model-a' } },
        accountSettings: {}, savedSecretResources: [savedKey('secret-a', 'fixture-key')],
        runtimeModelDescriptor: { id: 'model-a', name: 'Model A', capabilities: { toolRoundTrips: 'supported' } },
      }));
      if (!result.ok || result.authorization.deployment.kind !== 'external') {
        throw new Error(`Expected external LM Studio authorization: ${JSON.stringify(result)}`);
      }
      const { binding, prepared } = result.authorization;
      const endpoint = binding.endpoint;
      if (!('normalizedUrl' in endpoint) || typeof endpoint.normalizedUrl !== 'string') throw new Error('Expected external endpoint');
      const transport = binding.runtimeCredentialTransport;
      return await materializeLeasedAgentProviderBinding({
        lease: runtimeLease, agentId: 'codex', binding: { ...binding, endpoint: { ...endpoint, normalizedUrl: endpoint.normalizedUrl } }, prepared,
        credential: transport ? { kind: 'apiKey', transport, value: 'fixture-key' } : { kind: 'none' },
      });
    };
    await expect(materialize(plain)).resolves.toMatchObject({
      kind: 'engineConfig', engineConfig: { modelProvider: 'lmstudio', config: {} },
    });
    const output = await materialize(authenticated);
    if (output.kind !== 'engineConfig') throw new Error('Expected engine config');
    const providerKey = output.engineConfig.modelProvider;
    expect(providerKey).toMatch(/^happier_/);
    expect(output.engineConfig.config).toMatchObject({
      [`model_providers.${providerKey}`]: { base_url: url, env_key: CODEX_PROVIDER_SECRET_ENV_KEY },
    });
    expect(output.env).toContainEqual({ name: CODEX_PROVIDER_SECRET_ENV_KEY, value: 'fixture-key', source: 'provider' });
  });

  it('carries connection-owned model settings through authorization into native config and refuses an unsupported adapter', async () => {
    const base = grantedSettings();
    const settings = ProviderSettingsV1Schema.parse({ ...base, connections: base.connections.map(connection => ({
      ...connection, modelSettings: { 'model-a': { temperature: 0.4, maxTokens: 2048 },
        'other-model': { temperature: 0.8, maxTokens: 4096 } },
    })) });
    const runtimeLease = lease();
    const native = runtimeLease.registry.agentRuntimesByAgentId.get('codex')!;
    if (!native.hasPrimaryRuntime) throw new Error('Expected an executable Codex runtime fixture');
    const definition = runtimeLease.registry.contributes.agentDefinitionsById.get('codex')!;
    const nativeLease: PluginRuntimeRegistryLease = { ...runtimeLease, registry: {
      ...runtimeLease.registry,
      agentRuntimesByAgentId: new Map([['codex', { ...native, providerBinding: OPENCODE_PROVIDER_BINDING_ADAPTER_V1 }]]),
      contributes: { ...runtimeLease.registry.contributes, agentDefinitionsById: new Map([['codex', {
        ...definition, definition: { ...definition.definition,
          providerRequirements: normalizePluginManifestV2(OPENCODE_PLUGIN_MANIFEST).contributes.agents![0]!.providerRequirements!,
        },
      }]]) },
    } };
    const input = {
      selection: { v: 1 as const, updatedAt: 1, ref: {
        agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'model-a',
      } },
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex',
      accountSettings: accountSettings(settings), providerSettings: settings, registry, dnsEvidenceByEndpointUrl: dns,
    };
    expect(resolveProviderSpawnAuthorization(withSavedSecretMaterializer({ ...input, lease: runtimeLease }))).toMatchObject({
      ok: false, error: { code: 'provider_incompatible_with_agent' },
    });
    const resolved = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({ ...input, lease: nativeLease }));
    if (!resolved.ok || resolved.authorization.deployment.kind !== 'external') throw new Error('expected native binding authorization');
    const { binding, prepared } = resolved.authorization;
    const endpoint = binding.endpoint;
    if (!('normalizedUrl' in endpoint) || typeof endpoint.normalizedUrl !== 'string') throw new Error('expected external endpoint');
    expect(binding.modelSettings).toEqual({ temperature: 0.4, maxTokens: 2048 });
    const output = await materializeLeasedAgentProviderBinding({
      lease: nativeLease, agentId: 'codex', binding: { ...binding, endpoint: { ...endpoint, normalizedUrl: endpoint.normalizedUrl } }, prepared, credential: {
        kind: 'apiKey', transport: binding.runtimeCredentialTransport!, value: 'test-provider-key',
      },
    });
    expect(readOpenCodeInlineConfig(output)).toMatchObject({
      agent: { build: { temperature: 0.4 }, plan: { temperature: 0.4 } },
      provider: { [prepared.adapterBindingKey!]: { models: { 'model-a': { limit: { output: 2048 } } } } },
    });
  });

  it('admits only the gateway credential sets supported by the loaded native adapters', async () => {
    const agents = ['opencode', 'kilo', 'claude'] as const;
    const providerPluginId = 'happier.provider.cloudflare-ai-gateway';
    const providerKey = `${providerPluginId}/cloudflare-ai-gateway-openrouter`;
    const host = await resolveExecutablePluginRuntimeRegistry({
      pluginIds: [...agents.map(agentId => `happier.agent.${agentId}`), providerPluginId],
      resolveDevelopmentSourceAuthority: ({ pluginId, rootPath }) => ({
        kind: 'development', registeredRootId: `provider-credential-capacity:${pluginId}`,
        canonicalRoot: rootPath, observedRevision: 1,
      }),
    });
    executableRegistries.push(host);
    await host.activateContributionsOnDemand(agents.map(agentId => ({
      pluginId: `happier.agent.${agentId}`, family: 'agents', localId: agentId,
    })));
    const loadedLease = { ...lease(), registry: host };
    const contribution = host.contributes.providersByContributionKey?.get(providerKey);
    if (!contribution?.definition.credential) throw new Error('Expected the bundled Cloudflare Provider');
    const { credential } = contribution.definition;
    const [transport] = credential.transports;
    if (!transport?.additionalCredentials?.length) throw new Error('Expected the gateway companion');
    const extendedTransport = { ...transport, additionalCredentials: [...transport.additionalCredentials,
      { slotId: 'tenant', destination: { kind: 'httpHeader', name: 'x-tenant-key', format: 'raw' } },
    ] } as const;
    const model = { id: 'vendor/model', name: 'Vendor model', contextWindowTokens: 8192 };
    const baseUrl = 'https://gateway.ai.cloudflare.com/v1/test-account/test-gateway/openrouter';
    const dnsEvidenceByEndpointUrl = new Map([[baseUrl, ['1.1.1.1']]]);

    for (const agentId of ['opencode', 'kilo'] as const) {
      const agentTargetKey = `agent:happier.agent.${agentId}/${agentId}`;
      const boundAgent = readLeasedAgentProviderBindingAdapter({ lease: loadedLease, agentId });
      if (!boundAgent) throw new Error(`Expected the native ${agentId} adapter`);
      const prepare = (definition: typeof contribution.definition) => {
        const registry = { providersByContributionKey: new Map([[providerKey, { ...contribution, definition }]]) };
        const initial = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
          connections: [{ ...providerSettings().connections[0], source: { kind: 'contribution', contributionKey: providerKey },
            endpointOverrides: [{ endpointTemplateId: definition.endpointTemplates[0]!.id, baseUrl }] }],
        });
        const connectionInput = { connectionId, machineId: 'machine-a', registry, dnsEvidenceByEndpointUrl };
        const resolved = resolveProviderConnectionForMachine({ ...connectionInput, providerSettings: initial });
        if (resolved.status !== 'resolved') throw new Error(`Expected a gateway connection, got ${resolved.status}`);
        const granted = ProviderSettingsV1Schema.parse({ ...initial, accountGrants: [{ v: 1, connectionId,
          connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint, confirmedAt: 1 }],
        });
        return prepareProviderSpawnAuthorization({ ...connectionInput, agentTargetKey, agentId, lease: loadedLease,
          selection: { v: 1, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: connectionId, modelId: model.id } },
          accountSettings: accountSettings(granted), providerSettings: granted, runtimeModelDescriptor: model,
        });
      };
      expect(prepare(contribution.definition)).toMatchObject({ ok: true,
        companion: { additionalCredentials: transport.additionalCredentials },
      });
      const extended = ProviderContributionV1Schema.parse({ ...contribution.definition,
        credential: { ...credential, transports: [extendedTransport] },
      });
      // Compatibility owns the refusal: an extra companion is a hard credential_transport_unavailable reason.
      expect(prepare(extended)).toMatchObject({ ok: false, error: { code: 'provider_credential_transport_unavailable' } });
    }

    const claude = readLeasedAgentProviderBindingAdapter({ lease: loadedLease, agentId: 'claude' });
    if (!claude) throw new Error('Expected the native Claude adapter');
    const aggregate: typeof transport = { ...extendedTransport, protocols: ['anthropic'],
      destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
      additionalCredentials: [
        { slotId: 'gateway', destination: { kind: 'httpHeader', name: 'x-gateway-key', format: 'raw' } },
        { slotId: 'tenant', destination: { kind: 'httpHeader', name: 'x-tenant-key', format: 'raw' } },
      ],
    };
    expect(bindingCompatibility.selectProviderRuntimeCredentialTransportV1({
      agent: claude.support, protocol: 'anthropic', transports: [aggregate],
    })).toEqual(aggregate);
  });

  it('carries the admitted managed Ollama model settings into fresh and retained OpenCode requests', async () => {
    const agentTargetKey = 'agent:happier.agent.opencode/opencode';
    const contributionKey = 'happier.provider.ollama/ollama';
    const connectionId = ProviderConnectionIdSchema.parse('pc_ollama');
    const model = 'qwen3:8b';
    const neighbor = 'qwen3:4b';
    const runtimeRegistry = await resolveExecutablePluginRuntimeRegistry({
      pluginIds: ['happier.agent.opencode', 'happier.provider.ollama'],
      resolveDevelopmentSourceAuthority: ({ pluginId, rootPath }) => ({
        kind: 'development', registeredRootId: `managed-model-settings:${pluginId}`,
        canonicalRoot: rootPath, observedRevision: 1,
      }),
    });
    executableRegistries.push(runtimeRegistry);
    await runtimeRegistry.activateContributionsOnDemand([
      { pluginId: 'happier.agent.opencode', family: 'agents', localId: 'opencode' },
    ]);
    const runtimeLease: PluginRuntimeRegistryLease = {
      ...lease(), registry: runtimeRegistry,
    };
    const registry = { providersByContributionKey: runtimeRegistry.contributes.providersByContributionKey ?? new Map() };
    const initial = ProviderSettingsV1Schema.parse({
      ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: [{
        v: 1, id: connectionId, source: { kind: 'contribution', contributionKey }, role: 'default',
        displayName: 'Ollama', displayNameMode: 'automatic', revision: 1, createdAt: 1, updatedAt: 1,
        deployment: { kind: 'managedLocal' },
        modelSettings: { [model]: { temperature: 0, maxTokens: 2048 }, [neighbor]: { temperature: 0.8, maxTokens: 4096 } },
      }],
    });
    const connectionInput = { connectionId, machineId: 'machine-a', registry, dnsEvidenceByEndpointUrl: new Map() };
    const connection = resolveProviderConnectionForMachine({ ...connectionInput, providerSettings: initial });
    if (connection.status !== 'resolved' || connection.record.deployment.kind !== 'managedLocal') {
      throw new Error(`Ollama managed connection: ${JSON.stringify(connection)}`);
    }
    const settings = ProviderSettingsV1Schema.parse({ ...initial, machineGrants: [{
      v: 1, connectionId, machineId: connectionInput.machineId, endpointSetFingerprint: connection.record.endpointSetFingerprint,
      connectionSecurityFingerprint: connection.record.connectionSecurityFingerprint, confirmedAt: 1,
    }] });
    const managedProviderRuntime = await runtimeRegistry.acquireManagedProviderRuntime?.({ pluginId: 'happier.provider.ollama', localId: 'ollama' });
    if (!managedProviderRuntime) throw new Error('Expected the managed Ollama runtime');
    const managedPurposeBindingSnapshot = await resolveManagedProviderPurposeBindingSnapshot({
      implementationIdentity: connection.record.deployment.implementationIdentity,
      connectedAccounts: connection.record.deployment.managedRuntime.connectedAccounts,
      purposeBindingIntents: { v: 1, bindings: [] },
      resolveBindingIntent: async () => { throw new Error('Ollama has no Connected Account purpose'); },
    });
    const capturedAgentBinding = readLeasedAgentProviderBindingAdapter({ lease: runtimeLease, agentId: 'opencode' });
    if (!capturedAgentBinding) throw new Error('Expected OpenCode binding');
    const authorize = (modelId: string, providerSettings = settings, purposeBindings = managedPurposeBindingSnapshot) => {
      const modelDescriptor = { id: modelId, name: modelId, contextWindowTokens: 8192,
        capabilities: { toolRoundTrips: 'supported' as const } };
      const result = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
        ...connectionInput, agentTargetKey, agentId: 'opencode', lease: runtimeLease,
        selection: { v: 1, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: connectionId, modelId } },
        accountSettings: { providerSettingsV1: providerSettings }, providerSettings, managedProviderRuntime,
        managedPurposeBindingSnapshot: purposeBindings,
        runtimeModelDescriptor: modelDescriptor,
      }));
      if (!result.ok || result.authorization.deployment.kind !== 'managedLocal') {
        throw new Error(`Expected managed Ollama admission: ${JSON.stringify(result)}`);
      }
      return result.authorization;
    };

    const requests: Array<{ path: string | undefined; body: Record<string, unknown> }> = [];
    const gateway = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      requests.push({ path: req.url, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      res.end();
    });
    gateway.listen(0, '127.0.0.1');
    await once(gateway, 'listening');
    try {
      const address = gateway.address();
      if (!address || typeof address === 'string') throw new Error('Expected Ollama fixture address');
      const endpointUrl = `http://127.0.0.1:${address.port}/v1`;
      const send = async (metadata: NonNullable<ReturnType<typeof readSessionProviderBindingMetadataV1>>) => {
        const { runtimeBindingBasis, model, compatibilityFingerprint } = metadata;
        if (!runtimeBindingBasis || !model) throw new Error('Expected admitted model and basis');
        const output = await materializeRunnerManagedProviderAgentBinding({
          capturedAgentBinding, runtimeBindingBasis, model, endpointUrl, compatibilityFingerprint,
          modelSettings: metadata.modelSettings,
          credential: { kind: 'none' }, isCapturedAgentRegistrationCurrent: () => true,
          isManagedProviderCurrent: () => managedProviderRuntime.isCurrent(), cleanup: () => {},
        });
        const config = readOpenCodeInlineConfig(output);
        const [providerId, ...modelParts] = config.model.split('/');
        const modelId = modelParts.join('/');
        const provider = config.provider[providerId];
        if (!provider) throw new Error('Expected selected OpenCode Provider config');
        expect(provider.npm).toBe('@ai-sdk/openai-compatible');
        expect(Object.keys(provider.models)).toEqual([modelId]);
        // The native executable is the boundary fixture. Construct its controlled wire
        // request only from the configuration returned by the real OpenCode adapter.
        const response = await fetch(`${provider.options.baseURL}/chat/completions`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: modelId, messages: [{ role: 'user', content: 'Test' }],
            temperature: config.agent?.build?.temperature, max_tokens: provider.models[modelId]?.limit?.output }),
        });
        expect(response.ok).toBe(true);
      };
      const persisted = (binding: NonNullable<ReturnType<typeof readSessionProviderBindingMetadataV1>>) => {
        const metadata = readSessionProviderBindingMetadataV1(JSON.parse(JSON.stringify(
          applySessionProviderBindingMetadataV1({}, binding),
        )));
        if (!metadata) throw new Error('Expected persisted Session binding');
        return metadata;
      };
      const earlier = authorize(model, ProviderSettingsV1Schema.parse({ ...settings,
        connections: settings.connections.map(({ modelSettings: _settings, ...connection }) => connection),
      }));
      await send(persisted(earlier.sessionBindingMetadata));
      expect(requests[0]).toMatchObject({ path: '/v1/chat/completions', body: { model } });
      expect(requests[0]!.body).not.toHaveProperty('temperature');
      expect(requests[0]!.body).not.toHaveProperty('max_tokens');

      const admitted = authorize(model);
      expect(admitted.sessionBindingMetadata.runtimeBindingBasis).toEqual(earlier.sessionBindingMetadata.runtimeBindingBasis);
      expect(admitted.bindingSecurityFingerprint).toBe(earlier.bindingSecurityFingerprint);
      await send(admitted.sessionBindingMetadata);
      const retained = persisted(admitted.sessionBindingMetadata);
      await send(retained);

      const active: AuthorizedSessionModelTransitionTarget = {
        selection: { agentTargetKey, providerConnectionId: connectionId, modelId: model }, policy: 'restart_session',
        providerBinding: null, runtimeBindingBasis: retained.runtimeBindingBasis ?? null, sessionBindingMetadata: retained,
        revalidateBeforeEffect: async () => true,
      };
      const transition = createSessionModelTransitionAuthorizer({
        sessionId: 'managed-ollama-model-settings', machineId: 'machine-a', agentId: 'opencode', agentTargetKey,
        nativeModelApplyPolicy: 'restart_session', readActiveTarget: () => active,
        // Supply the daemon boundary result from real authorization rather than constructing its persisted binding.
        authorizeProviderTarget: async ({ selection, activeSelection, activeSessionBindingMetadata, managedPurposeBindingSnapshot }) => {
          const next = authorize(selection.modelId, settings, managedPurposeBindingSnapshot);
          const { sessionBindingMetadata } = next;
          if (!sessionBindingMetadata.runtimeBindingBasis) throw new Error('Expected the switched Provider basis');
          return { selection, model: next.binding.selection.model, sessionBindingMetadata,
            runtimeBindingBasis: sessionBindingMetadata.runtimeBindingBasis,
            policy: resolveProviderAuthorizationApplyPolicyForActiveBinding({ activeSelection, activeSessionBindingMetadata, next }),
          };
        },
      });
      const switched = await transition({ ...active.selection, modelId: neighbor });
      if (!switched.sessionBindingMetadata) throw new Error('Expected the switched Session binding');
      await send(persisted(switched.sessionBindingMetadata));
      expect(requests.slice(1).map(({ path, body }) => [path, body.model, body.temperature, body.max_tokens])).toEqual([
        ['/v1/chat/completions', model, 0, 2048],
        ['/v1/chat/completions', model, 0, 2048],
        ['/v1/chat/completions', neighbor, 0.8, 4096],
      ]);
    } finally {
      await new Promise<void>((resolve, reject) => gateway.close(error => error ? reject(error) : resolve()));
    }
  });

  it('refuses a manual Kimi Chat model without a context window and prepares native launch with one', async () => {
    const agentTargetKey = 'agent:happier.agent.kimi/kimi';
    const modelId = 'manual-kimi-chat';
    const template = normalizeCustomProviderTemplateV1({ name: 'Custom Chat gateway', protocol: 'openai-chat',
      baseUrl: 'https://gateway.example/v1', credentialStyle: 'bearer', catalog: 'manual' });
    const base = providerSettings();
    const initial = ProviderSettingsV1Schema.parse({ ...base, connections: [{ ...base.connections[0]!,
      role: 'named', displayNameMode: 'custom', source: { kind: 'custom', template } }],
      secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: 'secret-a' } } } });
    const resolution = resolveProviderConnectionForMachine({ connectionId, machineId: 'machine-a',
      providerSettings: initial, registry, dnsEvidenceByEndpointUrl: dns });
    if (resolution.status !== 'resolved') throw new Error('Expected resolved custom connection');

    const runtimeLease = lease();
    const runtime = runtimeLease.registry.agentRuntimesByAgentId.get('codex')!;
    if (!runtime.hasPrimaryRuntime) throw new Error('Expected executable runtime fixture');
    const support = normalizePluginManifestV2(KIMI_PLUGIN_MANIFEST).contributes.agents![0]!.providerRequirements!;
    const definition = runtimeLease.registry.contributes.agentDefinitionsById.get('codex')!;
    const kimiLease: PluginRuntimeRegistryLease = { ...runtimeLease, registry: {
      ...runtimeLease.registry,
      contributes: { ...runtimeLease.registry.contributes, agentDefinitionsById: new Map([['kimi', {
        ...definition, definition: { ...definition.definition, id: 'kimi', providerRequirements: support },
      }]]) },
      agentRuntimesByAgentId: new Map([['kimi', { ...runtime, agentId: 'kimi', pluginId: 'happier.agent.kimi',
        providerBinding: KIMI_PROVIDER_BINDING_ADAPTER_V1 }]]),
    } };
    const input = { selection: { v: 1 as const, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: connectionId, modelId } },
      machineId: 'machine-a', agentTargetKey, agentId: 'kimi', registry, dnsEvidenceByEndpointUrl: dns, lease: kimiLease };
    const settingsFor = (contextWindowTokens?: number) => ProviderSettingsV1Schema.parse({ ...initial,
      accountGrants: [{ v: 1, connectionId, confirmedAt: 1,
        connectionSecurityFingerprint: resolution.record.connectionSecurityFingerprint }],
      manualModelsByConnectionId: { [connectionId]: [{ id: modelId, addedAt: 1, contextWindowTokens }] },
    });
    const withWindow = settingsFor(32768);
    const authorize = (providerSettings: ProviderSettingsV1) => resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      ...input, accountSettings: accountSettings(providerSettings), providerSettings }));

    expect(authorize(settingsFor())).toMatchObject({ ok: false, error: { code: 'model_context_window_required' } });
    const admitted = authorize(withWindow);
    if (!admitted.ok || admitted.authorization.deployment.kind !== 'external') throw new Error('Expected exact Kimi launch binding');
    const { binding, prepared } = admitted.authorization;
    const endpoint = binding.endpoint;
    if (!('normalizedUrl' in endpoint) || typeof endpoint.normalizedUrl !== 'string') throw new Error('Expected external endpoint');
    const output = await materializeLeasedAgentProviderBinding({ lease: kimiLease, agentId: 'kimi',
      binding: { ...binding, endpoint: { ...endpoint, normalizedUrl: endpoint.normalizedUrl } }, prepared,
      credential: { kind: 'apiKey', transport: binding.runtimeCredentialTransport!, value: 'test-provider-key' } });
    expect(output).toMatchObject({ kind: 'configFile', files: [expect.objectContaining({
      relativePath: 'config.toml', utf8: expect.stringContaining('max_context_size = 32768'),
    })] });
  });

  it('keeps a same-id static descriptor authoritative over a runtime probe descriptor', () => {
    const settings = grantedSettings();
    const result = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: connectionId,
          modelId: 'model-a',
        },
      },
      runtimeModelDescriptor: {
        id: 'model-a',
        name: 'Probe Model A',
        capabilities: {
          toolRoundTrips: 'unsupported',
          reasoningControls: 'unsupported',
        },
      },
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      accountSettings: accountSettings(settings),
      providerSettings: settings,
      registry,
      dnsEvidenceByEndpointUrl: dns,
      lease: lease(),
    }));

    expect(result).toMatchObject({
      ok: true,
      authorization: {
        binding: {
          selection: {
            model: {
              id: 'model-a',
              name: 'Model A',
              capabilities: { toolRoundTrips: 'supported' },
            },
          },
        },
      },
    });
  });

  it.each(['provider', 'agent'] as const)('publishes a Gateway-returned snapshot using a contributed %s catalog name while retaining the exact routed id', (source) => {
    const vendor: ResolvedProviderContribution = {
      ...contribution, pluginId: 'acme.vendor', identity: { pluginId: 'acme.vendor', localId: 'vendor' },
      definition: ProviderContributionV1Schema.parse({ ...definition, id: 'vendor', catalog: {
        source: 'static', manualModelPolicy: 'allowed',
        staticModels: [{ id: 'vendor-fast', name: 'Vendor Fast', aliases: ['vendor-fast-pinned'], contextWindowTokens: 100_000 }],
      } }),
    };
    const agentBase = projectManifestAgentContribution({
      definition: PluginAgentContributionV2Schema.parse({ id: 'claude', title: 'Claude', primary: 'sessions',
        runtime: { kind: 'custom' }, capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }),
      provenance: 'first_party', source: { kind: 'bundled' }, pluginId: 'happier.agent.claude',
    });
    const vendorModels = 'staticModels' in vendor.definition.catalog ? vendor.definition.catalog.staticModels : [];
    const model = source === 'provider' ? vendorModels[0] : getAgentStaticModels(agentBase.id, { catalogOnly: true })[0];
    if (!model) throw new Error('Expected a contributed static model descriptor');
    const routedId = model.aliases?.[0] ?? model.id;
    const nameRegistry = resolveProviderContributionRegistryView({
      providersByContributionKey: new Map([
        [canonicalContributionKey, contribution], ...(source === 'provider' ? [['acme.vendor/vendor', vendor] as const] : []),
      ]),
      agentDefinitionsById: new Map(source === 'agent' ? [[agentBase.id, agentBase]] : []),
    }, 1);
    const settings = grantedSettings(nameRegistry);
    const result = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: { v: 1, updatedAt: 1, ref: {
        agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: routedId,
      } },
      runtimeModelDescriptor: { id: routedId, name: routedId, capabilities: { toolRoundTrips: 'supported' } },
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex',
      accountSettings: accountSettings(settings), providerSettings: settings, registry: nameRegistry,
      dnsEvidenceByEndpointUrl: dns, lease: lease(),
    }));
    if (!result.ok) throw new Error(result.error.code);
    expect(result.authorization.binding.selection.model).toEqual({
      id: routedId, name: model.name, capabilities: { toolRoundTrips: 'supported' },
    });
  });

  it('does not resurrect static metadata after an authoritative snapshot omits the model', () => {
    const settings = grantedSettings(authoritativeRegistry);
    const result = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: connectionId,
          modelId: 'model-a',
        },
      },
      runtimeCatalogSnapshotExists: true,
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      accountSettings: accountSettings(settings),
      providerSettings: settings,
      registry: authoritativeRegistry,
      dnsEvidenceByEndpointUrl: dns,
      lease: lease(),
    }));

    // The two-sided freeform policy admits the literal id, without the static capabilities the
    // loaded list no longer proves. Whether the model exists is the Provider's answer.
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.authorization.binding.selection.model).toMatchObject({ id: 'model-a' });
    expect(result.authorization.binding.selection.model.capabilities).toBeUndefined();
  });

  it('uses authoritative probe capabilities for a same-id static model at spawn', () => {
    const settings = grantedSettings(authoritativeRegistry);
    const result = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: connectionId,
          modelId: 'model-a',
        },
      },
      runtimeModelDescriptor: {
        id: 'model-a',
        name: 'API Model A',
        capabilities: {
          toolRoundTrips: 'unsupported',
          reasoningControls: 'unsupported',
        },
      },
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      accountSettings: accountSettings(settings),
      providerSettings: settings,
      registry: authoritativeRegistry,
      dnsEvidenceByEndpointUrl: dns,
      lease: lease(),
    }));

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'provider_incompatible_with_agent' },
    });
  });

  it('keeps the name of a same-id manual model and launches it with its observed tool support', () => {
    const settings = ProviderSettingsV1Schema.parse({
      ...grantedSettings(),
      manualModelsByConnectionId: {
        pc_gateway: [{
          id: 'manual-model',
          name: 'Manual model',
          addedAt: 1,
        }],
      },
    });
    const result = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: connectionId,
          modelId: 'manual-model',
        },
      },
      runtimeModelDescriptor: {
        id: 'manual-model',
        name: 'Probe manual model',
        capabilities: {
          toolRoundTrips: 'supported',
          reasoningControls: 'unsupported',
        },
      },
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      accountSettings: accountSettings(settings),
      providerSettings: settings,
      registry,
      dnsEvidenceByEndpointUrl: dns,
      lease: lease(),
    }));

    // The person's entry names the model; it states no tool support, so the observed fact decides.
    expect(result).toMatchObject({
      ok: true,
      authorization: { binding: { selection: { model: {
        id: 'manual-model', name: 'Manual model', capabilities: { toolRoundTrips: 'supported' },
      } } } },
    });
  });

  it('admits advisory unloaded models but blocks verified unloaded required-preflight models', async () => {
    const authorizeWithPolicy = async (
      preflightPolicy: 'advisory' | 'required',
    ) => {
      const localDefinition = ProviderContributionV1Schema.parse({
        ...definition,
        kind: 'local',
        endpointTemplates: [{
          id: 'responses',
          protocol: 'openai-responses',
          localUrlCandidates: ['http://127.0.0.1:1234/v1'],
          capabilities: {
            streaming: 'supported',
            toolRoundTrips: 'supported',
            statefulResponses: 'supported',
            reasoningControls: 'supported',
          },
        }],
        credential: undefined,
        catalog: {
          source: 'static+probe',
          manualModelPolicy: 'catalog-only',
          staticModels: [{
            id: 'model-a',
            name: 'Model A',
            capabilities: { toolRoundTrips: 'supported' },
          }],
          probes: [{
            endpointTemplateId: 'responses',
            path: '/models',
            parser: 'lmstudio-native-models',
            reportsModelLoadState: true,
          }],
        },
        modelLoad: {
          endpointTemplateId: 'responses',
          path: '/models/load',
          request: 'json-model-id-v1',
          confirmation: 'refresh-catalog-load-state',
          preflightPolicy,
        },
      });
      const localContribution: ResolvedProviderContribution = {
        ...contribution,
        definition: localDefinition,
      };
      const localRegistry = {
        providersByContributionKey: new Map([
          [canonicalContributionKey, localContribution],
        ]),
      };
      const initial = providerSettings();
      const ungranted = resolveProviderConnectionForMachine({
        connectionId,
        machineId: 'machine-a',
        providerSettings: initial,
        registry: localRegistry,
        dnsEvidenceByEndpointUrl: new Map(),
      });
      if (ungranted.status !== 'resolved') {
        throw new Error('Expected local Provider connection');
      }
      const settings = ProviderSettingsV1Schema.parse({
        ...initial,
        machineGrants: [{
          v: 1,
          connectionId,
          machineId: 'machine-a',
          connectionSecurityFingerprint:
            ungranted.record.connectionSecurityFingerprint,
          endpointSetFingerprint: ungranted.record.endpointSetFingerprint,
          confirmedAt: 1,
        }],
      });
      const authorizedConnection = resolveProviderConnectionForMachine({
        connectionId,
        machineId: 'machine-a',
        providerSettings: settings,
        registry: localRegistry,
        dnsEvidenceByEndpointUrl: new Map(),
      });
      if (authorizedConnection.status !== 'resolved') {
        throw new Error('Expected authorized local Provider connection');
      }
      const endpoint = authorizedConnection.record.endpoints.find(
        (candidate) => candidate.endpointTemplateId === 'responses',
      );
      if (!endpoint) throw new Error('Expected local Provider endpoint');
      const probeRequestFingerprint = createProviderProbeRequestFingerprintV1({
        method: 'GET',
        endpointUrl: endpoint.normalizedUrl,
        path: '/models',
        parser: 'lmstudio-native-models',
        publicHeaders: endpoint.publicHeaders,
      });
      const observationAuthorizationFingerprint =
        createProviderObservationAuthorizationFingerprintV1({
          accountSettingsScopeKey: 'account-a',
          selectedSecretBindingId: null,
          selectedSecretRecordFingerprint: null,
          credential: null,
        });
      const runtimeState = ProviderRuntimeStateFileV1Schema.parse({
        v: 1,
        machineId: 'machine-a',
        endpointHealth: [],
        catalogs: [{
          key: {
            machineId: 'machine-a',
            connectionId,
            catalogFingerprint: createProviderCatalogFingerprintV1({
              probeRequestFingerprints: [probeRequestFingerprint],
            }),
            observationAuthorizationFingerprint,
          },
          state: {
            catalogObservationId: `current-${preflightPolicy}`,
            snapshot: {
              models: [{
                id: 'model-a',
                name: 'Model A',
                capabilities: { toolRoundTrips: 'supported' },
              }],
              observedAt: 20,
              stale: false,
            },
            staleProbeModels: [],
          },
          lastAccessedAt: 20,
        }],
        modelLoadStates: [{
          key: {
            machineId: 'machine-a',
            connectionId,
            catalogObservationId: `current-${preflightPolicy}`,
            modelId: 'model-a',
          },
          loadState: 'unloaded',
          observedAt: 20,
          lastAccessedAt: 20,
        }],
      });
      const snapshot: ActiveAccountSettingsSnapshot = {
        source: 'network',
        settings: AccountSettingsSchema.parse(accountSettings(settings)),
        providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(settings).catalog },
        settingsVersion: 1,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [key],
        scopeKey: 'account-a',
      };
      return await createRuntimeProviderSpawnAuthorizationAttempt({
        selection: {
          v: 1,
          updatedAt: 1,
          ref: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: connectionId,
            modelId: 'model-a',
          },
        },
        machineId: 'machine-a',
        agentTargetKey: 'agent:happier.agent.codex/codex',
        agentId: 'codex',
        lease: lease(
          undefined,
          true,
          'restart_session',
          localRegistry.providersByContributionKey,
          true,
        ),
        getAccountSettingsSnapshot: () => snapshot,
        runtimeStateStore: { read: async () => runtimeState },
        resolveAddresses: async () => ['127.0.0.1'],
        materializationBaseDir: '/unused',
        sessionId: `model-load-${preflightPolicy}`,
      });
    };

    const required = await authorizeWithPolicy('required');
    expect(required).toMatchObject({
      ok: false,
      error: {
        code: 'provider_model_unloaded',
        connectionId,
        machineId: 'machine-a',
        action: 'load_model',
      },
    });

    const advisory = await authorizeWithPolicy('advisory');
    expect(advisory.ok).toBe(true);
    if (advisory.ok) advisory.attempt.cleanupOnFailure();
  });

  it('carries managed family facts through the real probe, stored projection and effort admission', async () => {
    const provider = ProviderContributionV1Schema.parse(CLIPROXYAPI_PROVIDER_CONTRIBUTION);
    if (!('probes' in provider.catalog)) throw new Error('Expected the real managed probe declaration');
    const implementationIdentity = { pluginId: 'happier.provider.cliproxyapi', localId: provider.id };
    const managedRuntime = resolveProviderManagedRuntimeFromContributionV1({ implementationIdentity, definition: { ...provider, managedRuntime: provider.managedRuntime! } });
    const families = managedRuntime.connectedAccounts;
    // Recorded r1110c shape: /models supplies ids/names/purposes, never effort metadata.
    const rows = families.flatMap(family => (family.purpose === 'meta-upstream'
      ? family.staticModels ?? [] : family.staticModels?.slice(0, 1) ?? []).map(model => ({
      id: model.id, name: model.name, happier_connected_account_purposes: [{ consumer: implementationIdentity, purpose: family.purpose }],
    })));
    const uniqueRows = [...new Map(rows.map(row => [row.id, row])).values()];
    const runtimeStore = createProviderRuntimeStateStore({
      happyHomeDir: await mkdtemp(join(tmpdir(), 'gw-effort-')), machineId: 'machine-a',
    });
    const fingerprint = createProviderObservationAuthorizationFingerprintV1({
      selectedSecretBindingId: null, selectedSecretRecordFingerprint: null, credential: null,
    });
    const service = createProviderCatalogService({
      client: createProviderProbeHttpClient({ resolveAddresses: async () => ['127.0.0.1'] }),
      authorization: {
        authorize: async () => ({ ok: true as const, ticket: {}, credentialRef: null, observationAuthorizationFingerprint: fingerprint }),
        authorizeDestination: async () => ({ ok: true as const }),
        resolveCredential: async () => { throw new Error('No credential lookup for a managed probe'); },
      },
      managedCatalogRuntime: { launch: async () => ({
        ok: true as const, endpointUrl: () => 'http://127.0.0.1:45123/v1', isCurrent: () => true, close: async () => {},
        access: { request: async () => ({ status: 200, headers: { 'content-type': 'application/json' },
          body: new Response(JSON.stringify({ data: uniqueRows })).body }) },
      }) },
      runtimeStore, now: () => 10_000, createObservationId: () => 'gw-effort-observation',
    });
    expect(await service.refresh({ connectionId, machineId: 'machine-a', endpoints: [], probes: provider.catalog.probes!,
      managedSources: [{ implementationIdentity, managedRuntime, purposeBindings: { v: 1, bindings: [] },
        endpointTemplateId: 'cliproxyapi-openai-responses', protocol: 'openai-responses',
        sourceRegistryVersion: provider.catalog.sourceRegistryVersion!, publicHeaders: {} }],
    })).toMatchObject({ status: 'success' });
    const state = await runtimeStore.read();
    expect(state.catalogs[0]!.state.snapshot?.models).toHaveLength(uniqueRows.length);
    for (const row of uniqueRows) {
        const family = families.find(family => family.purpose === row.happier_connected_account_purposes[0]!.purpose)!;
        const declared = family.staticModels!.find(model => model.id === row.id)!;
        const model = runtimeCatalog.selectProviderRuntimeCatalogModel({ runtimeState: state, machineId: 'machine-a', connectionId,
          catalogFingerprint: state.catalogs[0]!.key.catalogFingerprint,
          currentObservationAuthorizationFingerprints: new Set([fingerprint]), modelId: declared.id });
        expect(model?.modelOptions, `${family.purpose}/${declared.id}`).toEqual(declared.modelOptions);
        expect(model?.capabilities).toEqual(declared.capabilities);
    }
    const model = runtimeCatalog.selectProviderRuntimeCatalogModel({ runtimeState: state, machineId: 'machine-a', connectionId,
      catalogFingerprint: state.catalogs[0]!.key.catalogFingerprint,
      currentObservationAuthorizationFingerprints: new Set([fingerprint]), modelId: 'muse-spark-1.2-contributor' });
    expect(model?.modelOptions?.find(option => option.id === 'reasoning_effort')?.options?.map(option => option.value))
      .toEqual(['minimal', 'low', 'medium', 'high', 'xhigh']);
    const initialSettings = grantedSettings();
    const connection = resolveProviderConnectionForMachine({ connectionId, machineId: 'machine-a',
      providerSettings: initialSettings, registry, dnsEvidenceByEndpointUrl: dns });
    if (connection.status !== 'resolved' || !model) throw new Error('Expected projected model and resolved connection');
    const runtimeLease = lease();
    const adapter = readLeasedAgentProviderBindingAdapter({ lease: runtimeLease, agentId: 'codex' });
    if (!adapter) throw new Error('Expected the admitted Agent adapter');
    const settings = initialSettings;
    for (const [effort, allowed] of [['minimal', true], ['max', false]] as const) {
      const result = spawnResolution.resolveProviderSpawnSelection({
        selection: { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: connectionId, modelId: 'muse-spark-1.2-contributor' } },
        machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex',
        accountSettings: accountSettings(settings), providerSettings: settings, registry, dnsEvidenceByEndpointUrl: dns,
        lease: runtimeLease, runtimeModelDescriptor: model, runtimeCatalogSnapshotExists: true,
        sessionConfigOptionOverrides: { v: 1, updatedAt: 1, overrides: { reasoning_effort: { value: effort, updatedAt: 1 } } },
      });
      expect(result.ok, result.ok ? effort : JSON.stringify(result.error)).toBe(allowed);
    }
  });

  it.each([
    { requested: 'minimal', allowed: false, declared: false, agentValues: ['low', 'high'] },
    { requested: 'minimal', allowed: false, declared: true, agentValues: ['low', 'high'] },
    { requested: 'low', allowed: true, declared: true, agentValues: ['low', 'high'] },
    { requested: 'ultra', allowed: false, declared: true },
    { requested: 'medium', allowed: false, declared: true },
    { requested: 'high', allowed: true, declared: true },
    { requested: null, allowed: true, declared: true },
    { requested: undefined, allowed: true, declared: true },
    { requested: 'high', allowed: true, declared: false },
    { requested: 'minimal', allowed: true, declared: false },
    { requested: 'minimal', allowed: false, declared: false, controls: 'unsupported' as const },
    { requested: 'minimal', allowed: true, declared: false, controls: 'unknown' as const },
    { requested: 'minimal', allowed: true, declared: false, controls: 'supported' as const },
    { requested: undefined, allowed: true, declared: false },
    { requested: 'high', allowed: false, declared: false, sendsUnlisted: null },
    { requested: 'high', allowed: false, declared: false, sendsUnlisted: 'reasoning_models' as const },
    { requested: 'high', allowed: false, declared: false, controls: 'unknown' as const, sendsUnlisted: 'reasoning_models' as const },
    { requested: 'high', allowed: true, declared: false, controls: 'supported' as const, sendsUnlisted: 'reasoning_models' as const },
    { requested: 'high', allowed: true, declared: true, sendsUnlisted: null },
    { requested: undefined, allowed: true, declared: false, sendsUnlisted: null },
    { requested: 'high', allowed: true, declared: false, sendsUnlisted: null, reopensSession: true as const },
    { requested: 'ultra', allowed: false, declared: true, sendsUnlisted: null, reopensSession: true as const, modelChosenAt: 1 },
    { requested: 'ultra', allowed: true, declared: true, sendsUnlisted: null, reopensSession: true as const, modelChosenAt: 2 },
  ])('admits effort against the selected Provider model ($requested, declared=$declared, unlisted=$sendsUnlisted, reopens=$reopensSession, modelChosenAt=$modelChosenAt)', ({ requested, allowed, declared, controls, agentValues, sendsUnlisted, reopensSession, modelChosenAt }) => {
    const modelId = controls ? 'observed-model' : 'model-a';
    const settings = ProviderSettingsV1Schema.parse({ ...grantedSettings(), manualModelsByConnectionId: {
      [connectionId]: [{ id: 'model-a', addedAt: 1, ...(declared ? { reasoningEffortLevels: ['low', 'high'] } : {}) }],
    } });
    const prepare = vi.fn(() => ({ v: 1 as const, materialization: 'engineConfig' as const, adapterBindingKey: 'gateway' }));
    const selection = { v: 1 as const, updatedAt: modelChosenAt ?? 1,
      ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId } };
    const effort = requested !== undefined ? { v: 1 as const, updatedAt: 1,
      overrides: { reasoning_effort: { value: requested, updatedAt: 1 } } } : undefined;
    const metadata = { machineId: 'machine-a', path: '/workspace/project', flavor: 'codex', codexSessionId: 'thread-1',
      modelSelectionIntentV1: { v: 1, updatedAt: selection.updatedAt, selection: selection.ref },
      sessionConfigOptionOverridesV1: effort };
    const reopen = modelChosenAt === undefined ? undefined : buildInactiveSessionResumeSpawnOptions({
      sessionId: 'stopped-session', rawSession: {}, metadata, incomingOptions: { sessionConfigOptionOverrides: effort },
    });
    if (modelChosenAt !== undefined) expect(reopen?.modelSelection).toEqual(selection);
    const result = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: reopen?.modelSelection ?? selection,
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex',
      accountSettings: accountSettings(settings), providerSettings: settings, registry,
      dnsEvidenceByEndpointUrl: dns, lease: lease(prepare, true, 'restart_session', registry.providersByContributionKey,
        false, () => true, false, undefined, undefined, agentValues, sendsUnlisted),
      ...(reopensSession ? { reopensSession } : {}),
      ...(controls ? { runtimeModelDescriptor: { id: modelId, name: modelId,
        capabilities: { reasoningControls: controls, toolRoundTrips: 'supported' as const } } } : {}),
      sessionConfigOptionOverrides: reopen ? reopen.sessionConfigOptionOverrides : effort,
    }));
    expect(result.ok).toBe(allowed);
    if (result.ok && reopen) {
      expect(resolveApplicableSessionConfigOptionOverridesFromMetadataSnapshot({
        metadata, modelSelection: selection.ref,
        providerModelOptions: result.authorization.binding.selection.model.modelOptions ?? null,
      })).toEqual([]);
    }
    if (!allowed) {
      expect(result).toMatchObject({ ok: false, error: {
        code: 'provider_model_config_option_unsupported', retryable: false, action: 'choose_model' } });
      expect(prepare).not.toHaveBeenCalled();
    }
  });

  it('authorizes successive model selections with their own exact model bindings', () => {
    const settings = grantedSettings();
    const runtimeLease = lease(undefined, true, 'live');
    const authorize = (modelId: string) => resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: connectionId,
          modelId,
        },
      },
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      accountSettings: accountSettings(settings),
      providerSettings: settings,
      registry,
      dnsEvidenceByEndpointUrl: dns,
      lease: runtimeLease,
      runtimeModelDescriptor: {
        id: modelId,
        name: modelId,
        capabilities: { toolRoundTrips: 'supported' },
      },
    }));
    const current = authorize('model-a');
    const next = authorize('model-b');
    if (!current.ok || !next.ok) throw new Error('Expected exact Provider authorizations');
    expect(current.authorization.binding.selection.model.id).toBe('model-a');
    expect(next.authorization.binding.selection.model.id).toBe('model-b');
  });

  it.each([
    { toolRoundTrips: 'supported', experimental: false, effort: undefined },
    { toolRoundTrips: 'unsupported', experimental: false, effort: undefined },
    { toolRoundTrips: 'unsupported', experimental: false, effort: 'on' },
    { toolRoundTrips: 'supported', experimental: true, effort: undefined },
  ] as const)('uses a cold managed family declaration ($toolRoundTrips, experimental=$experimental, effort=$effort)', ({ toolRoundTrips, experimental, effort }) => {
    const familyDefinition = ProviderContributionV1Schema.parse({ ...managedContribution.definition,
      compatibilityOverrides: experimental ? managedContribution.definition.compatibilityOverrides?.map(override => ({
        ...override, status: 'experimental',
      })) : [],
      catalog: { source: 'probe', manualModelPolicy: 'allowed', sourceRegistryVersion: 'gateway-registry:v1',
        probes: [{ endpointTemplateId: 'responses', path: '/models', parser: 'openai-models' }] },
      connectedAccounts: managedContribution.definition.connectedAccounts!.map(family => ({
        ...family, staticModels: [{ id: 'model-a', name: 'Model A', capabilities: { toolRoundTrips } }],
      })),
      managedRuntime: { ...managedContribution.definition.managedRuntime,
      },
    });
    const familyRegistry = { providersByContributionKey: new Map([[canonicalContributionKey,
      { ...managedContribution, definition: familyDefinition }]]) };
    const settings = managedGrantedSettings(familyRegistry);
    // Declared through the owner's type so the testkit's const inference keeps it mutable.
    const managedPurposeBindingSnapshot: Parameters<typeof resolveProviderSpawnAuthorization>[0]['managedPurposeBindingSnapshot'] = { v: 1, bindings: [{
      purpose: { consumer: managedContribution.identity, purpose: 'upstream' },
      target: { kind: 'account', account: { service: { pluginId: 'happier.connected-account.example', localId: 'example' }, accountId: 'account-a' } },
    }] };
    const result = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: connectionId, modelId: 'model-a' } },
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex',
      accountSettings: { providerSettingsV1: settings }, providerSettings: settings, registry: familyRegistry,
      dnsEvidenceByEndpointUrl: new Map(), lease: lease(), managedProviderRuntime: exactManagedProviderRuntime(),
      managedPurposeBindingSnapshot,
      ...(effort ? { sessionConfigOptionOverrides: { v: 1, updatedAt: 1, overrides: { reasoning_effort: { value: effort, updatedAt: 1 } } } } : {}),
    }));
    expect(result, JSON.stringify(result)).toMatchObject(toolRoundTrips === 'supported' ? { ok: true }
      : { ok: false, error: { code: 'provider_incompatible_with_agent' } });
  });

  it.each<{ roleModels: Record<string, string>; accepted: boolean; consumesHelpers: boolean }>([
    { roleModels: { fast: 'model-a', default: 'model-a' }, accepted: true, consumesHelpers: true },
    { roleModels: { reviewer: 'model-a' }, accepted: true, consumesHelpers: true },
    { roleModels: { reviewer: 'missing-helper' }, accepted: false, consumesHelpers: true },
    { roleModels: {}, accepted: true, consumesHelpers: true },
    { roleModels: { fast: 'probe-helper' }, accepted: true, consumesHelpers: true },
    { roleModels: { fast: 'missing-helper' }, accepted: false, consumesHelpers: true },
    { roleModels: { fast: 'missing-helper' }, accepted: true, consumesHelpers: false },
  ])('admits managed helper models with the existing model catalog: %j', ({ roleModels, accepted, consumesHelpers }) => {
    const settings = managedGrantedSettings();
    settings.connections[0] = { ...settings.connections[0]!, roleModels };
    const result = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: connectionId,
          modelId: 'model-a',
        },
      },
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      accountSettings: { providerSettingsV1: settings },
      providerSettings: settings,
      registry: managedRegistry,
      dnsEvidenceByEndpointUrl: new Map(),
      lease: lease(undefined, false, undefined, undefined, undefined, undefined, consumesHelpers),
      runtimeCatalogSnapshotExists: true,
      runtimeAdditionalModelDescriptors: [{ id: 'probe-helper', name: 'Probe helper',
        capabilities: { toolRoundTrips: 'supported' } }],
      managedProviderRuntime: exactManagedProviderRuntime(),
      managedPurposeBindingSnapshot: {
        v: 1,
        bindings: [{
          purpose: {
            consumer: { pluginId: 'acme.gateway', localId: 'gateway' },
            purpose: 'upstream',
          },
          target: {
            kind: 'account',
            account: {
              service: {
                pluginId: 'happier.connected-account.example',
                localId: 'example',
              },
              accountId: 'account-a',
            },
          },
        }],
      },
    } satisfies Omit<Parameters<typeof resolveProviderSpawnAuthorization>[0], 'savedSecretMaterializer'>));

    if (!accepted) {
      expect(result).toMatchObject({ ok: false, error: { code: 'provider_model_not_found' } });
      return;
    }
    expect(result).toMatchObject({
      ok: true,
      authorization: {
        deployment: {
          kind: 'managedLocal',
          contribution: {
            provenance: 'first_party',
            source: { kind: 'bundled' },
          },
          implementation: {
            kind: 'managedLocal',
            purposeBindings: {
              bindings: [{
                purpose: {
                  consumer: { pluginId: 'acme.gateway', localId: 'gateway' },
                  purpose: 'upstream',
                },
                target: {
                  kind: 'account',
                  account: { accountId: 'account-a' },
                },
              }],
            },
          },
        },
        binding: {
          ...(consumesHelpers ? { roleModels } : {}),
          selection: {
            connectionId,
            model: expect.objectContaining({ id: 'model-a', name: 'Model A' }),
          },
          endpoint: {
            endpointTemplateId: 'responses',
            protocol: 'openai-responses',
          },
          runtimeCredentialTransport: {
            id: 'bearer',
            destination: {
              kind: 'httpHeader',
              name: 'authorization',
              format: 'bearer',
            },
          },
        },
        credentialReference: { kind: 'none' },
        ticket: {
          selectedSecretBindingId: null,
          selectedSecretRecordFingerprint: null,
        },
        sessionBindingMetadata: {
          runtimeBindingBasis: {
            v: 1,
            deployment: {
              kind: 'managedLocal',
              purposeBindings: {
                bindings: [{
                  target: {
                    kind: 'account',
                    account: { accountId: 'account-a' },
                  },
                }],
              },
            },
            connectionId,
            credentialAuthorization: {
              connectionSecurityFingerprint: expect.any(String),
              grantFingerprint: expect.any(String),
            },
          },
        },
      },
    });
    if (result.ok && !consumesHelpers) expect(result.authorization.binding.roleModels).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('127.0.0.1');
    expect(JSON.stringify(result)).not.toContain('localhost');
  });

  it.each([
    { consumesHelpers: false, helperState: 'incompatible' },
    { consumesHelpers: false, helperState: 'stale' },
    { consumesHelpers: true, helperState: 'incompatible' },
    { consumesHelpers: true, helperState: 'stale' },
  ] as const)('observes only consumed helper models during remote hub authorization: %j', async ({ consumesHelpers, helperState }) => {
    const sharedContribution: ResolvedProviderContribution = {
      ...managedContribution,
      definition: ProviderContributionV1Schema.parse({
        ...managedContribution.definition,
        managedRuntime: { ...managedContribution.definition.managedRuntime, sharing: 'connectionMachine' },
      }),
    };
    const sharedRegistry = {
      providersByContributionKey: new Map([[canonicalContributionKey, sharedContribution]]),
    };
    const settings = managedGrantedSettings(sharedRegistry, 'machine-hub');
    settings.connections[0] = { ...settings.connections[0]!, roleModels: { fast: 'helper-model' } };
    const resolution = resolveProviderConnectionForMachine({
      connectionId, machineId: 'machine-a', providerSettings: settings,
      registry: sharedRegistry, dnsEvidenceByEndpointUrl: new Map(),
    });
    if (resolution.status !== 'resolved') throw new Error('Expected remote gateway connection');
    const snapshot: ActiveAccountSettingsSnapshot = {
      source: 'network', settings: AccountSettingsSchema.parse({ providerSettingsV1: settings }),
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(settings).catalog },
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: 'account-a',
    };
    const result = await createRuntimeProviderSpawnAuthorizationAttempt({
      selection: { v: 1, updatedAt: 1, ref: {
        agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'model-a',
      } },
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex',
      lease: lease(undefined, false, undefined, sharedRegistry.providersByContributionKey, false, undefined, consumesHelpers),
      getAccountSettingsSnapshot: () => snapshot,
      materializationBaseDir: '/unused',
      resolveManagedPurposeBindingIntent: async (input) => ({ purpose: input.purpose, target: input.target }),
      // The hub RPC is the system boundary; compatibility and admission remain real.
      readModelProjection: async (request, signal) => {
        signal.throwIfAborted();
        expect(request).toMatchObject({ machineId: 'machine-hub', refreshPolicy: 'current_only', sourceCatalog: true });
        const rows = [
          { id: 'model-a', name: 'Model A', capabilities: { toolRoundTrips: 'supported' as const } },
          { id: 'helper-model', name: 'Helper model', capabilities: {
            toolRoundTrips: helperState === 'incompatible' ? 'unsupported' as const : 'supported' as const,
          } },
        ].map((descriptor) => {
          const compatibility = projectProviderModelSourceStateV1({ endpoint: {
            id: 'responses', protocol: 'openai-responses', capabilities: sharedContribution.definition.endpointTemplates[0]!.capabilities,
          } }, descriptor);
          return {
            ref: { agentTargetKey: request.agentTargetKey, providerConnectionId: connectionId, modelId: descriptor.id },
            descriptor, compatibility,
            application: { agentTargetKey: request.agentTargetKey, implementationIdentity: sharedContribution.identity,
              endpointTemplateId: 'responses', protocol: compatibility.result.selectedProtocol },
            sources: { manual: false, static: false, probe: true }, confidence: 'probe',
            endpointHealth: 'not_checked', catalog: { stale: descriptor.id === 'helper-model' && helperState === 'stale' },
            loadState: 'unknown', visibility: 'visible',
          };
        });
        return DaemonProviderModelProjectionResponseV1Schema.parse({
          status: 'success', agentTargetKey: request.agentTargetKey,
          groups: [{ connectionId, providerName: 'Gateway', connectionName: 'Gateway', connectionRole: 'default',
            connectionDisplayNameMode: 'automatic', connectionRevision: 7,
            sourceAuthority: { provider: { identity: sharedContribution.identity, definitionRevision: 1 },
              connectionSecurityFingerprint: resolution.record.connectionSecurityFingerprint },
            authorization: { authorized: true }, modelLoadAction: 'descriptor_absent', manualModelPolicy: 'allowed',
            supportsFreeformModelIds: false, suppressedConnectedServiceIds: [], rows }],
        });
      },
    });
    if (consumesHelpers) {
      expect(result).toMatchObject({ ok: false, error: { code: helperState === 'incompatible'
        ? 'provider_incompatible_with_agent' : 'provider_endpoint_unavailable' } });
    } else {
      expect(result).toMatchObject({ ok: true, attempt: { authorization: {
        binding: { selection: { model: { id: 'model-a' } } },
      } } });
      if (result.ok) {
        expect(result.attempt.authorization.binding.roleModels).toBeUndefined();
        result.attempt.cleanupOnFailure();
      }
    }
  });

  it('authorizes a credential-free managed Provider without fabricating a bearer', () => {
    const credentialFreeContribution: ResolvedProviderContribution = {
      ...managedContribution,
      definition: ProviderContributionV1Schema.parse({
        ...managedContribution.definition,
        credential: undefined,
      }),
    };
    const credentialFreeRegistry = {
      providersByContributionKey: new Map([[canonicalContributionKey, credentialFreeContribution]]),
    };
    const settings = managedGrantedSettings(credentialFreeRegistry);
    const result = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: connectionId,
          modelId: 'model-a',
        },
      },
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      accountSettings: { providerSettingsV1: settings },
      providerSettings: settings,
      registry: credentialFreeRegistry,
      dnsEvidenceByEndpointUrl: new Map(),
      lease: lease(
        undefined,
        true,
        'restart_session',
        credentialFreeRegistry.providersByContributionKey,
        true,
      ),
      managedProviderRuntime: exactManagedProviderRuntime(),
      managedPurposeBindingSnapshot: {
        v: 1,
        bindings: [{
          purpose: {
            consumer: { pluginId: 'acme.gateway', localId: 'gateway' },
            purpose: 'upstream',
          },
          target: {
            kind: 'account',
            account: {
              service: {
                pluginId: 'happier.connected-account.example',
                localId: 'example',
              },
              accountId: 'account-a',
            },
          },
        }],
      },
    } satisfies Omit<Parameters<typeof resolveProviderSpawnAuthorization>[0], 'savedSecretMaterializer'>));

    expect(result).toMatchObject({
      ok: true,
      authorization: {
        binding: { runtimeCredentialTransport: null },
        credentialReference: { kind: 'none' },
        sessionBindingMetadata: {
          runtimeBindingBasis: { runtimeCredentialTransport: null },
        },
      },
    });
    expect(JSON.stringify(result)).not.toContain('managed-runtime-bearer');
  });

  it('carries a managed endpoint template public header into the authorized Agent binding', () => {
    const headerManagedContribution: ResolvedProviderContribution = {
      ...managedContribution,
      definition: ProviderContributionV1Schema.parse({
        ...managedContribution.definition,
        endpointTemplates: managedContribution.definition.endpointTemplates.map((template) => ({
          ...template,
          publicHeaders: { 'x-route': 'tenant-a' },
        })),
      }),
    };
    const declaredHeaders = headerManagedContribution.definition.endpointTemplates[0]?.publicHeaders;
    expect(declaredHeaders).toBeTruthy();
    const headerManagedRegistry = {
      providersByContributionKey: new Map([[canonicalContributionKey, headerManagedContribution]]),
    };
    const settings = managedGrantedSettings(headerManagedRegistry);
    const result = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: connectionId,
          modelId: 'model-a',
        },
      },
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      accountSettings: { providerSettingsV1: settings },
      providerSettings: settings,
      registry: headerManagedRegistry,
      dnsEvidenceByEndpointUrl: new Map(),
      lease: lease(),
      managedProviderRuntime: exactManagedProviderRuntime(),
      managedPurposeBindingSnapshot: {
        v: 1,
        bindings: [{
          purpose: {
            consumer: { pluginId: 'acme.gateway', localId: 'gateway' },
            purpose: 'upstream',
          },
          target: {
            kind: 'account',
            account: {
              service: {
                pluginId: 'happier.connected-account.example',
                localId: 'example',
              },
              accountId: 'account-a',
            },
          },
        }],
      },
    } satisfies Omit<Parameters<typeof resolveProviderSpawnAuthorization>[0], 'savedSecretMaterializer'>));

    expect(result).toMatchObject({
      ok: true,
      authorization: {
        binding: {
          endpoint: {
            endpointTemplateId: 'responses',
            publicHeaders: declaredHeaders,
          },
        },
      },
    });
  });

  it.each([
    ['development', { kind: 'path' } as const],
    ['installed', { kind: 'package' } as const],
  ])('authorizes an exact current public managed Provider runtime from a %s plugin', async (_kind, source) => {
    const externalManagedContribution: ResolvedProviderContribution = {
      provenance: 'external',
      source,
      pluginId: managedContribution.pluginId,
      identity: managedContribution.identity,
      definition: managedContribution.definition,
    };
    const providersByContributionKey = new Map([
      [canonicalContributionKey, externalManagedContribution],
    ]);
    const externalManagedRegistry = { providersByContributionKey };
    const settings = managedGrantedSettings(externalManagedRegistry);
    const managedPurposeBindingSnapshot = {
      v: 1 as const,
      bindings: [{
        purpose: {
          consumer: { pluginId: 'acme.gateway', localId: 'gateway' },
          purpose: 'upstream',
        },
        target: {
          kind: 'account' as const,
          account: {
            service: {
              pluginId: 'happier.connected-account.example',
              localId: 'example',
            },
            accountId: 'account-a',
          },
        },
      }],
    };
    const snapshot: ActiveAccountSettingsSnapshot = {
      source: 'network',
      settings: AccountSettingsSchema.parse({ providerDefaultModelSelectionsByAgentTargetKeyV1: settings.defaultsByAgentTargetKey }),
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(settings).catalog },
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: 'account-a',
    };
    const acquireManagedProviderRuntime = vi.fn(
      async () => exactManagedProviderRuntime(),
    );
    const runtimeLease = lease(
      undefined,
      true,
      'restart_session',
      providersByContributionKey,
    );
    Object.assign(runtimeLease.registry, { acquireManagedProviderRuntime });

    const authorizationInput = {
      selection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: connectionId,
          modelId: 'model-a',
        },
      },
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      lease: runtimeLease,
      getAccountSettingsSnapshot: () => snapshot,
      managedPurposeBindingSnapshot,
      materializationBaseDir: '/unused',
      sessionId: `managed-${_kind}`,
    } satisfies Parameters<
      typeof createRuntimeProviderSpawnAuthorizationAttempt
    >[0];
    const result = await createRuntimeProviderSpawnAuthorizationAttempt(
      authorizationInput,
    );

    expect(acquireManagedProviderRuntime).toHaveBeenCalledWith({
      pluginId: 'acme.gateway',
      localId: 'gateway',
    });
    expect(result).toMatchObject({
      ok: true,
      attempt: {
        authorization: {
          deployment: {
            kind: 'managedLocal',
            contribution: {
              provenance: 'external',
              source,
            },
            implementation: {
              implementationIdentity: {
                pluginId: 'acme.gateway',
                localId: 'gateway',
              },
              managedRuntime: {
                kind: 'managed',
                endpointTemplateIds: ['responses'],
              },
            },
          },
          sessionBindingMetadata: {
            runtimeBindingBasis: {
              deployment: {
                kind: 'managedLocal',
                implementationIdentity: {
                  pluginId: 'acme.gateway',
                  localId: 'gateway',
                },
                managedRuntime: {
                  kind: 'managed',
                  endpointTemplateIds: ['responses'],
                },
              },
            },
          },
        },
      },
    });

    for (const unavailableRuntime of [
      null,
      exactManagedProviderRuntime(
        () => false,
      ),
    ]) {
      Object.assign(runtimeLease.registry, {
        acquireManagedProviderRuntime: vi.fn(
          async () => unavailableRuntime,
        ),
      });
      await expect(
        createRuntimeProviderSpawnAuthorizationAttempt(
          authorizationInput,
        ),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: 'provider_connection_invalid' },
      });
    }

    const {
      managedPurposeBindingSnapshot: _omittedPurposeBindings,
      ...withoutPurposeBindings
    } = authorizationInput;
    await expect(
      createRuntimeProviderSpawnAuthorizationAttempt(
        withoutPurposeBindings,
      ),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'provider_connection_invalid' },
    });
  });

  it('reauthorizes an active managed binding from its immutable snapshot without calling C', async () => {
    const settings = managedGrantedSettings();
    const managedPurposeBindingSnapshot = {
      v: 1 as const,
      bindings: [{
        purpose: {
          consumer: { pluginId: 'acme.gateway', localId: 'gateway' },
          purpose: 'upstream',
        },
        target: {
          kind: 'account' as const,
          account: {
            service: {
              pluginId: 'happier.connected-account.example',
              localId: 'example',
            },
            accountId: 'account-a',
          },
        },
      }],
    };
    const currentSnapshot: ActiveAccountSettingsSnapshot = {
      source: 'network',
      settings: AccountSettingsSchema.parse({ providerDefaultModelSelectionsByAgentTargetKeyV1: settings.defaultsByAgentTargetKey }),
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(settings).catalog },
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: 'account-a',
    };

    const result = await createRuntimeProviderSpawnAuthorizationAttempt({
      selection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: connectionId,
          modelId: 'model-a',
        },
      },
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      lease: lease(
        undefined,
        true,
        'restart_session',
        managedRegistry.providersByContributionKey,
      ),
      getAccountSettingsSnapshot: () => currentSnapshot,
      managedPurposeBindingSnapshot,
      materializationBaseDir: '/unused',
      sessionId: 'managed-active-snapshot',
    });

    expect(result).toMatchObject({
      ok: true,
      attempt: {
        authorization: {
          deployment: {
            implementation: {
              purposeBindings: managedPurposeBindingSnapshot,
            },
          },
        },
      },
    });
  });

  it('separates exact managed effect custody from transferred lifetime currentness', async () => {
    const experimentalDefinition = ProviderContributionV1Schema.parse({
      ...managedContribution.definition,
      compatibilityOverrides: [],
    });
    const experimentalContribution: ResolvedProviderContribution = {
      ...managedContribution,
      definition: experimentalDefinition,
    };
    const providersByContributionKey = new Map([
      [canonicalContributionKey, experimentalContribution],
    ]);
    const experimentalRegistry = { providersByContributionKey };
    const managedSettings = managedGrantedSettings(experimentalRegistry);
    const resolution = resolveProviderConnectionForMachine({
      connectionId,
      machineId: 'machine-a',
      providerSettings: managedSettings,
      registry: experimentalRegistry,
      dnsEvidenceByEndpointUrl: new Map(),
    });
    if (resolution.status !== 'resolved') {
      throw new Error('Expected experimental managed connection');
    }
    if (!('staticModels' in experimentalDefinition.catalog)) {
      throw new Error('Expected static managed model');
    }
    const model = experimentalDefinition.catalog.staticModels[0]!;
    const snapshot = (
      settings: ProviderSettingsV1,
      settingsVersion: number,
    ): ActiveAccountSettingsSnapshot => ({
      source: 'network',
      settings: AccountSettingsSchema.parse({ providerDefaultModelSelectionsByAgentTargetKeyV1: settings.defaultsByAgentTargetKey }),
      providerConnectionsCatalog: { status: 'ready', revision: settingsVersion, catalog: splitProviderSettingsV1(settings).catalog },
      settingsVersion,
      loadedAtMs: settingsVersion,
      settingsSecretsReadKeys: [],
      scopeKey: 'account-a',
    });
    let currentSnapshot = snapshot(managedSettings, 1);
    const resolveBindingIntent = vi.fn<
      ResolveManagedProviderPurposeBindingIntent
    >(async (input) => ({
      purpose: input.purpose,
      target: input.target,
    }));
    const runtimeLease = lease(
      undefined,
      true,
      'restart_session',
      providersByContributionKey,
    );
    const result = await createRuntimeProviderSpawnAuthorizationAttempt({
      selection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: connectionId,
          modelId: model.id,
        },
      },
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      lease: runtimeLease,
      getAccountSettingsSnapshot: () => currentSnapshot,
      resolveManagedPurposeBindingIntent: resolveBindingIntent,
      materializationBaseDir: '/unused',
      sessionId: 'managed-currentness',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.code);
    expect(resolveBindingIntent).toHaveBeenCalledTimes(1);

    currentSnapshot = snapshot(ProviderSettingsV1Schema.parse({
      ...managedSettings,
      machineGrants: [],
    }), 3);
    expect(result.attempt.isRetainedAuthorizationCurrent({ isExactRetainedRuntimeCurrent: () => true })).toBe(false);

    currentSnapshot = snapshot(managedSettings, 4);
    const revisionAttempt = await createRuntimeProviderSpawnAuthorizationAttempt({
      selection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: connectionId,
          modelId: model.id,
        },
      },
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      lease: runtimeLease,
      getAccountSettingsSnapshot: () => currentSnapshot,
      resolveManagedPurposeBindingIntent: resolveBindingIntent,
      materializationBaseDir: '/unused',
      sessionId: 'managed-revision-currentness',
    });
    expect(revisionAttempt.ok).toBe(true);
    if (!revisionAttempt.ok) throw new Error(revisionAttempt.error.code);
    await expect(revisionAttempt.attempt.revalidateBeforeCommit()).resolves.toMatchObject({
      ok: true,
    });
    // Nothing was materialized, so there is no exit cleanup to transfer.
    const transferredCleanup = revisionAttempt.attempt.takeCleanupOnExit();
    expect(transferredCleanup).toBeNull();
    currentSnapshot = snapshot(ProviderSettingsV1Schema.parse({
      ...managedSettings,
      connections: managedSettings.connections.map((connection) => (
        connection.id === connectionId
          ? {
              ...connection,
              displayName: 'Renamed gateway',
              revision: connection.revision + 1,
              updatedAt: connection.updatedAt + 1,
            }
          : connection
      )),
    }), 5);
    await expect(revisionAttempt.attempt.revalidateBeforeEffect()).resolves.toEqual({ ok: true });
    await expect(revisionAttempt.attempt.revalidateBeforeCommit()).resolves.toEqual({ ok: true });
    transferredCleanup?.();

    currentSnapshot = snapshot(managedSettings, 6);
    const generationAttempt = await createRuntimeProviderSpawnAuthorizationAttempt({
      selection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: connectionId,
          modelId: model.id,
        },
      },
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      lease: runtimeLease,
      getAccountSettingsSnapshot: () => currentSnapshot,
      resolveManagedPurposeBindingIntent: resolveBindingIntent,
      materializationBaseDir: '/unused',
      sessionId: 'managed-facet-currentness',
    });
    expect(generationAttempt.ok).toBe(true);
    if (!generationAttempt.ok) throw new Error(generationAttempt.error.code);
    const isExactRetainedRuntimeCurrent = () => true;
    expect(generationAttempt.attempt.isRetainedAuthorizationCurrent({
      isExactRetainedRuntimeCurrent,
    })).toBe(true);
    providersByContributionKey.delete(canonicalContributionKey);
    expect(generationAttempt.attempt.isRetainedAuthorizationCurrent({})).toBe(true);
    await expect(createRuntimeProviderSpawnAuthorizationAttempt({
      selection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: connectionId,
          modelId: model.id,
        },
      },
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      lease: runtimeLease,
      getAccountSettingsSnapshot: () => currentSnapshot,
      resolveManagedPurposeBindingIntent: resolveBindingIntent,
      materializationBaseDir: '/unused',
      sessionId: 'managed-new-claim-after-removal',
    })).resolves.toMatchObject({ ok: false });

    currentSnapshot = snapshot(ProviderSettingsV1Schema.parse({
      ...managedSettings,
      machineGrants: [],
    }), 7);
    expect(generationAttempt.attempt.isRetainedAuthorizationCurrent({})).toBe(false);
  });

  it('never reads inherited machine override rows for legal prototype-name machine ids', async () => {
    const base = providerSettings();
    const settings = ProviderSettingsV1Schema.parse({
      ...base,
      connections: [{
        ...base.connections[0],
        endpointOverridesByMachineId: {
          'machine-other': [{ endpointTemplateId: 'responses', baseUrl: 'https://other.example/v1' }],
        },
      }],
    });

    await expect(collectProviderConnectionDnsEvidence({
      connectionId,
      machineId: 'toString',
      providerSettings: settings,
      registry,
      resolveAddresses: async () => ['1.1.1.1'],
      lifetime: { wallDeadlineAtMs: Date.now() + 60_000 },
    })).resolves.toBeInstanceOf(Map);
  });

  it('collects DNS evidence for bracketed IPv6 endpoints through the unwrapped hostname', async () => {
    const base = providerSettings();
    const settings = ProviderSettingsV1Schema.parse({
      ...base,
      connections: [{
        ...base.connections[0],
        endpointOverrides: [{
          endpointTemplateId: 'responses',
          baseUrl: 'https://[::1]:4873/v1',
        }],
      }],
    });
    const resolvedHostnames: string[] = [];

    const evidence = await collectProviderConnectionDnsEvidence({
      connectionId,
      machineId: 'machine-a',
      providerSettings: settings,
      registry,
      resolveAddresses: async (hostname) => {
        resolvedHostnames.push(hostname);
        return hostname === '::1' ? ['::1'] : ['1.1.1.1'];
      },
      lifetime: { wallDeadlineAtMs: Date.now() + 60_000 },
    });

    expect(resolvedHostnames).toContain('::1');
    expect(resolvedHostnames).not.toContain('[::1]');
    expect(evidence.get('https://[::1]:4873/v1')).toEqual(['::1']);
  });

  it('resolves one exact connection/model/endpoint/transport and mints a non-secret ticket', () => {
    const settings = grantedSettings();
    const prepare = vi.fn(() => ({ v: 1 as const, materialization: 'engineConfig' as const, adapterBindingKey: 'gateway' }));
    const result = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'model-a' } },
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex', accountSettings: accountSettings(settings),
      providerSettings: settings, registry, dnsEvidenceByEndpointUrl: dns, lease: lease(prepare),
    }));

    expect(result).toMatchObject({
      ok: true,
      authorization: {
        binding: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          selection: {
            connectionId,
            model: expect.objectContaining({ id: 'model-a', name: 'Model A' }),
          },
          endpoint: { endpointTemplateId: 'responses', protocol: 'openai-responses' },
          runtimeCredentialTransport: { id: 'bearer' },
        },
        support: { authIsolation: { suppressConnectedServiceIds: [CODEX_OPENAI_CONNECTED_ACCOUNT_SERVICE_KEY] } },
        credentialReference: { kind: 'apiKey', secretId: 'secret-a' },
        ticket: { connectionRevision: 7, selectedSecretBindingId: 'secret-a',
          grantFingerprint: createProviderAccountGrantFingerprintV1(settings.accountGrants[0]!), },
        sessionBindingMetadata: {
          v: 1,
          connectionId,
          contributionKey,
          connectionRevision: 7,
          protocol: 'openai-responses',
          materialization: 'engineConfig',
          adapterBindingKey: 'gateway',
          compatibilityFingerprint: expect.any(String),
          bindingSecurityFingerprint: expect.any(String),
          runtimeBindingBasis: {
            v: 1,
            deployment: { kind: 'external' },
            agentTargetKey: 'agent:happier.agent.codex/codex',
            connectionId,
            endpoint: {
              endpointTemplateId: 'responses',
              normalizedUrl: 'https://gateway.example/v1',
              protocol: 'openai-responses',
            },
            credentialAuthorization: {
              connectionSecurityFingerprint: expect.any(String),
              grantFingerprint: expect.any(String),
              selectedSecretBindingId: 'secret-a',
              selectedSecretRecordFingerprint: expect.any(String),
            },
          },
          displaySnapshot: {
            providerName: 'Gateway',
            connectionName: 'Gateway',
            connectionRole: 'default',
            connectionDisplayNameMode: 'automatic',
          },
        },
      },
    });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain('secret-value');
  });

  it('keeps a tools-capable non-reasoning model launchable and carries only the reasoning fact to materialization', () => {
    const settings = grantedSettings();
    const result = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: connectionId,
          modelId: 'probe-non-reasoning',
        },
      },
      runtimeModelDescriptor: {
        id: 'probe-non-reasoning',
        name: 'Probe non-reasoning',
        capabilities: {
          toolRoundTrips: 'supported',
          reasoningControls: 'unsupported',
        },
      },
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      accountSettings: accountSettings(settings),
      providerSettings: settings,
      registry,
      dnsEvidenceByEndpointUrl: dns,
      lease: lease(),
    }));

    expect(result).toMatchObject({
      ok: true,
      authorization: {
        binding: {
          selection: {
            connectionId,
            model: expect.objectContaining({
              id: 'probe-non-reasoning',
              capabilities: expect.objectContaining({ reasoningControls: 'unsupported' }),
            }),
          },
        },
      },
    });
  });

  it('refuses a selected model that explicitly lacks the Agent-required tool capability', () => {
    const settings = grantedSettings();
    const result = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: connectionId,
          modelId: 'probe-no-tools',
        },
      },
      runtimeModelDescriptor: {
        id: 'probe-no-tools',
        name: 'Probe no tools',
        capabilities: {
          toolRoundTrips: 'unsupported',
          reasoningControls: 'unsupported',
        },
      },
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      accountSettings: accountSettings(settings),
      providerSettings: settings,
      registry,
      dnsEvidenceByEndpointUrl: dns,
      lease: lease(),
    }));

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'provider_incompatible_with_agent' },
    });
  });

  it('refuses stale grants before adapter preparation or secret decryption', () => {
    const prepare = vi.fn(() => ({ v: 1 as const, materialization: 'engineConfig' as const, adapterBindingKey: 'unused' }));
    const settings = providerSettings();
    const result = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'model-a' } },
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex', accountSettings: accountSettings(settings),
      providerSettings: settings, registry, dnsEvidenceByEndpointUrl: dns, lease: lease(prepare),
    }));

    expect(result).toMatchObject({ ok: false, error: { code: 'provider_connection_disabled' } });
    expect(prepare).not.toHaveBeenCalled();
  });

  it('keeps imported predecessor Voice Chat models ungranted for executable OpenCode admission', async () => {
    // Genuine predecessor fields: ../0.2 OpenAiCompatVoiceAgentClient reads
    // chatBaseUrl/chatApiKey and directly sends chatModel/commitModel over HTTP.
    // This vector is shared with the Protocol explicit-import owner regression.
    const legacyChat = { chatBaseUrl: 'https://chat.compatibility.test/v1',
      chatModel: 'compatibility-chat', commitModel: 'compatibility-commit' };
    const id = ProviderConnectionIdSchema.parse('voice-openai-compatible-chat');
    const imported = prepareProviderConnectionImportV1(DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, {
      connection: { v: 1, id, role: 'named', displayName: 'Voice OpenAI-compatible Chat',
        displayNameMode: 'custom', deployment: { kind: 'external' }, revision: 0, createdAt: 0, updatedAt: 0,
        source: { kind: 'custom', template: normalizeCustomProviderTemplateV1({
          name: 'Voice OpenAI-compatible Chat', protocol: 'openai-chat', baseUrl: legacyChat.chatBaseUrl,
          credentialStyle: 'bearer', catalog: 'manual',
        }) } },
      secretBindings: { account: { apiKey: formatSharedSavedSecretRefV1('legacy-chat-resource') } },
      manualModels: [legacyChat.chatModel, legacyChat.commitModel].map(modelId => ({ id: modelId, addedAt: 0 })),
    });
    expect(imported.status).toBe('prepared');
    if (imported.status !== 'prepared') throw new Error('Expected the canonical Chat import');
    const providerSettings = composeProviderSettingsV1(imported.catalog, {});
    expect(providerSettings.accountGrants).toEqual([]);
    expect(providerSettings.machineGrants).toEqual([]);
    const runtimeRegistry = await resolveExecutablePluginRuntimeRegistry({
      pluginIds: ['happier.agent.opencode'],
      resolveDevelopmentSourceAuthority: ({ pluginId, rootPath }) => ({
        kind: 'development', registeredRootId: `provider-spawn-fixture:${pluginId}`,
        canonicalRoot: rootPath, observedRevision: 1,
      }),
    });
    executableRegistries.push(runtimeRegistry);
    const agentTargetKey = 'agent:happier.agent.opencode/opencode';
    for (const modelId of [legacyChat.chatModel, legacyChat.commitModel]) {
      expect(resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
        selection: { v: 1, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: id, modelId } },
        machineId: 'machine-a', agentTargetKey, agentId: 'opencode', accountSettings: {}, providerSettings,
        registry: { providersByContributionKey: runtimeRegistry.contributes.providersByContributionKey ?? new Map() },
        dnsEvidenceByEndpointUrl: new Map([[legacyChat.chatBaseUrl, ['1.1.1.1']]]),
        lease: { registry: runtimeRegistry, source: 'active', durableRevision: -1, release: async () => {} },
      }))).toMatchObject({ ok: false, error: { code: 'provider_connection_disabled' } });
    }
  });

  it('authorizes a current probe descriptor without granting missing catalog-only models freeform authority', () => {
    const catalogOnlyContribution: ResolvedProviderContribution = {
      ...contribution,
      definition: ProviderContributionV1Schema.parse({
        ...definition,
        catalog: { ...definition.catalog, manualModelPolicy: 'catalog-only' },
      }),
    };
    const catalogOnlyRegistry = {
      providersByContributionKey: new Map([[canonicalContributionKey, catalogOnlyContribution]]),
    };
    const settings = grantedSettings(catalogOnlyRegistry);
    const nonFreeformLease = lease(undefined, false);
    const base = {
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      accountSettings: accountSettings(settings),
      providerSettings: settings,
      registry: catalogOnlyRegistry,
      dnsEvidenceByEndpointUrl: dns,
      lease: nonFreeformLease,
    } as const;

    const active = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      ...base,
      selection: {
        v: 1,
        updatedAt: 1,
        ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'probe-only' },
      },
      runtimeModelDescriptor: {
        id: 'probe-only',
        name: 'Probe only',
        aliases: ['probe-latest'],
        costTier: 'low',
        capabilities: { toolRoundTrips: 'supported' },
      },
    }));
    if (!active.ok) throw new Error(`Expected current probe authorization, received ${active.error.code}`);
    expect(active).toMatchObject({
      ok: true,
      authorization: {
        binding: {
          selection: {
            connectionId,
            model: expect.objectContaining({
              id: 'probe-only', name: 'Probe only', aliases: ['probe-latest'], costTier: 'low',
            }),
          },
        },
      },
    });

    const missing = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      ...base,
      selection: {
        v: 1,
        updatedAt: 1,
        ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'disappeared' },
      },
    }));
    expect(missing).toMatchObject({
      ok: false,
      error: { code: 'provider_model_not_found', action: 'choose_model' },
    });
  });

  it('preserves configured manual and two-sided freeform model authority', () => {
    const settings = ProviderSettingsV1Schema.parse({
      ...grantedSettings(),
      manualModelsByConnectionId: {
        pc_gateway: [{ id: 'manual-model', name: 'Manual model', addedAt: 1 }],
      },
    });
    const authorize = (modelId: string) => resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId } },
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex', accountSettings: accountSettings(settings),
      providerSettings: settings, registry, dnsEvidenceByEndpointUrl: dns, lease: lease(),
    }));

    for (const modelId of ['manual-model', 'freeform-model']) {
      expect(authorize(modelId)).toMatchObject({ ok: true, authorization: { binding: { selection: { model: { id: modelId } } } } });
    }
    // A Provider that only takes models by name has no list to compare with.
    const listless = { providersByContributionKey: new Map([[canonicalContributionKey, { ...contribution,
      definition: ProviderContributionV1Schema.parse({ ...definition, catalog: { source: 'manual', manualModelPolicy: 'allowed' } }) }]]) };
    const byName = grantedSettings(listless);
    const typed = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'typed-model' } },
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex', accountSettings: accountSettings(byName),
      providerSettings: byName, registry: listless, dnsEvidenceByEndpointUrl: dns, lease: lease(),
    }));
    expect(typed).toMatchObject({ ok: true, authorization: { binding: { selection: { model: { id: 'typed-model' } } } } });
  });

  it('never reads inherited manual-model rows for legal prototype-name connection ids', () => {
    const inheritedNameConnectionId = ProviderConnectionIdSchema.parse('toString');
    const settings = grantedSettingsForConnection(inheritedNameConnectionId);

    expect(resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: inheritedNameConnectionId,
          modelId: 'freeform-model',
        },
      },
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      accountSettings: accountSettings(settings),
      providerSettings: settings,
      registry,
      dnsEvidenceByEndpointUrl: dns,
      lease: lease(),
    }))).toMatchObject({ ok: true, authorization: { binding: { selection: { model: { id: 'freeform-model' } } } } });
  });

  it('refuses an exact configured target mismatch even when both targets share one runtime agent adapter', () => {
    const settings = grantedSettings();
    const result = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'backend:codex:configured:work',
          providerConnectionId: connectionId,
          modelId: 'model-a',
        },
      },
      machineId: 'machine-a',
      agentTargetKey: 'backend:codex:configured:personal',
      agentId: 'codex',
      accountSettings: accountSettings(settings),
      providerSettings: settings,
      registry,
      dnsEvidenceByEndpointUrl: dns,
      lease: lease(),
    }));

    expect(result).toMatchObject({ ok: false, error: { code: 'provider_incompatible_with_agent' } });
  });
});

describe('shared provider probe authorization resolver', () => {
  it.each(['current Account', 'legacy Account', 'current Machine', 'legacy Machine'] as const)(
    'checks captured grant authority at dispatch only for opaque legacy Machine grants: %s', kind => {
      const machine = kind.endsWith('Machine');
      const evidence = new Map([['https://gateway.example/v1', [machine ? '10.0.0.1' : '1.1.1.1']]]);
      const initial = grantedSettings();
      const resolved = resolveProviderConnectionForMachine({ connectionId, machineId: 'machine-a',
        providerSettings: initial, registry, dnsEvidenceByEndpointUrl: evidence });
      if (resolved.status !== 'resolved') throw new Error('Expected configured source');
      const fingerprints = kind.startsWith('legacy') ? resolved.record.legacyGrantFingerprints! : resolved.record;
      const grant = { v: 1 as const, connectionId, confirmedAt: 1,
        connectionSecurityFingerprint: fingerprints.connectionSecurityFingerprint };
      const settings = ProviderSettingsV1Schema.parse({ ...initial,
        accountGrants: machine ? [] : [grant], machineGrants: machine ? [{ ...grant, machineId: 'machine-a',
          endpointSetFingerprint: fingerprints.endpointSetFingerprint }] : [],
      });
      let authorityReads = 0;
      // Observe actual authority reads without replacing any domain decision.
      const observed = { ...settings,
        get accountGrants() { authorityReads += 1; return settings.accountGrants; },
        get machineGrants() { authorityReads += 1; return settings.machineGrants; },
      };
      const authorization = resolveProviderProbeAuthorization(withSavedSecretMaterializer({
        request: { connectionId, machineId: 'machine-a', endpointTemplateId: 'responses',
          endpointUrl: 'https://gateway.example/v1', protocol: 'openai-responses',
          path: '/models', parser: 'openai-models', probeRequestFingerprint: createProviderProbeRequestFingerprintV1({
            method: 'GET', endpointUrl: 'https://gateway.example/v1', path: '/models', parser: 'openai-models',
            publicHeaders: {},
          }) },
        accountSettings: accountSettings(settings), providerSettings: observed,
        settingsRead: { settings: observed, diagnostics: [] }, registry, dnsEvidenceByEndpointUrl: evidence,
      }));
      if (!authorization.ok || authorization.ticket.deployment === 'managedLocal') throw new Error('Expected external probe admission');
      const destination = assessProviderEndpoint('https://gateway.example/v1', {
        resolvedAddresses: [machine ? '10.0.0.1' : '1.1.1.1'], privateNetworkConfirmed: true,
      });
      authorityReads = 0;
      expect(authorization.ticket.authorizeDestination?.(destination)).toEqual({ ok: true });
      expect(authorityReads).toBe(kind === 'legacy Machine' ? 1 : 0);
      if (machine) expect(authorization.ticket.authorizeDestination?.(assessProviderEndpoint(
        'https://gateway.example/v1', { resolvedAddresses: ['10.0.0.2'], privateNetworkConfirmed: true },
      ))).toMatchObject(kind === 'legacy Machine' ? { ok: false, error: { code: 'provider_machine_grant_stale' } } : { ok: true });
    });

  it.each(['machine-a', 'machine-b'])('G1 authorizes the managed catalog only on the saved gateway machine %s', gatewayMachineId => {
    const settings = managedGrantedSettings(managedRegistry, gatewayMachineId);
    const purposeBindings = {
      v: 1 as const,
      bindings: [{
        purpose: {
          consumer: { pluginId: 'acme.gateway', localId: 'gateway' },
          purpose: 'upstream',
        },
        target: {
          kind: 'account' as const,
          account: {
            service: {
              pluginId: 'happier.connected-account.example',
              localId: 'example',
            },
            accountId: 'account-a',
          },
        },
      }],
    };
    const managedRuntime = resolveProviderManagedRuntimeFromContributionV1({
      implementationIdentity: managedContribution.identity,
      definition: { ...managedContribution.definition, managedRuntime: managedContribution.definition.managedRuntime! },
    });
    const request = {
      deployment: 'managedLocal' as const,
      connectionId,
      machineId: 'machine-a',
      implementationIdentity: managedContribution.identity,
      managedRuntime,
      purposeBindings,
      endpointTemplateId: 'responses',
      protocol: 'openai-responses' as const,
      sourceRegistryVersion: 'gateway-registry:v1',
      path: '/models',
      parser: 'openai-models' as const,
      probeRequestFingerprint: createProviderManagedProbeRequestFingerprintV1({
        implementationIdentity: managedContribution.identity,
        managedRuntime,
        purposeBindings,
        endpointTemplateId: 'responses',
        protocol: 'openai-responses',
        sourceRegistryVersion: 'gateway-registry:v1',
        method: 'GET',
        path: '/models',
        parser: 'openai-models',
        publicHeaders: {},
      }),
    };
    const result = resolveProviderProbeAuthorization(withSavedSecretMaterializer({
      request,
      accountSettings: { providerSettingsV1: settings },
      providerSettings: settings,
      registry: managedRegistry,
      dnsEvidenceByEndpointUrl: new Map(),
      managedPurposeBindingSnapshot: purposeBindings,
    }));

    if (gatewayMachineId !== request.machineId) {
      expect(result).toMatchObject({ ok: false, error: { code: 'provider_not_enabled_on_machine' } });
      return;
    }

    expect(result).toMatchObject({
      ok: true,
      ticket: {
        deployment: 'managedLocal',
        connectionId,
        connectionRevision: 7,
        machineId: 'machine-a',
        endpointTemplateId: 'responses',
        implementationIdentity: managedContribution.identity,
        managedRuntime,
      },
      credentialRef: null,
      observationAuthorizationFingerprint: expect.stringMatching(
        /^observation-authorization:v1:/,
      ),
    });
    expect(result).not.toHaveProperty('ticket.endpointUrl');
  });

  it('binds the declared managed endpoint public header into the expected probe request fingerprint', () => {
    const headerManagedContribution: ResolvedProviderContribution = {
      ...managedContribution,
      definition: ProviderContributionV1Schema.parse({
        ...managedContribution.definition,
        endpointTemplates: managedContribution.definition.endpointTemplates.map((template) => ({
          ...template,
          publicHeaders: { 'x-route': 'tenant-a' },
        })),
      }),
    };
    const declaredHeaders = headerManagedContribution.definition.endpointTemplates[0]?.publicHeaders;
    if (!declaredHeaders) throw new Error('Expected the fixture to declare public headers');
    const headerManagedRegistry = {
      providersByContributionKey: new Map([[canonicalContributionKey, headerManagedContribution]]),
    };
    const settings = managedGrantedSettings(headerManagedRegistry);
    const purposeBindings = {
      v: 1 as const,
      bindings: [{
        purpose: {
          consumer: { pluginId: 'acme.gateway', localId: 'gateway' },
          purpose: 'upstream',
        },
        target: {
          kind: 'account' as const,
          account: {
            service: {
              pluginId: 'happier.connected-account.example',
              localId: 'example',
            },
            accountId: 'account-a',
          },
        },
      }],
    };
    const managedRuntime = resolveProviderManagedRuntimeFromContributionV1({
      implementationIdentity: headerManagedContribution.identity,
      definition: { ...headerManagedContribution.definition, managedRuntime: headerManagedContribution.definition.managedRuntime! },
    });
    const request = (publicHeaders: Readonly<Record<string, string>>) => ({
      deployment: 'managedLocal' as const,
      connectionId,
      machineId: 'machine-a',
      implementationIdentity: headerManagedContribution.identity,
      managedRuntime,
      purposeBindings,
      endpointTemplateId: 'responses',
      protocol: 'openai-responses' as const,
      sourceRegistryVersion: 'gateway-registry:v1',
      path: '/models',
      parser: 'openai-models' as const,
      probeRequestFingerprint: createProviderManagedProbeRequestFingerprintV1({
        implementationIdentity: headerManagedContribution.identity,
        managedRuntime,
        purposeBindings,
        endpointTemplateId: 'responses',
        protocol: 'openai-responses',
        sourceRegistryVersion: 'gateway-registry:v1',
        method: 'GET',
        path: '/models',
        parser: 'openai-models',
        publicHeaders,
      }),
    });
    const authorize = (publicHeaders: Readonly<Record<string, string>>) =>
      resolveProviderProbeAuthorization(withSavedSecretMaterializer({
        request: request(publicHeaders),
        accountSettings: { providerSettingsV1: settings },
        providerSettings: settings,
        registry: headerManagedRegistry,
        dnsEvidenceByEndpointUrl: new Map(),
        managedPurposeBindingSnapshot: purposeBindings,
      }));

    expect(authorize(declaredHeaders)).toMatchObject({ ok: true });
    expect(authorize({})).toMatchObject({
      ok: false,
      error: { code: 'provider_probe_authorization_invalid' },
    });
  });

  it('uses the same connection grant and SavedSecret identity without requiring an agent', () => {
    const settings = grantedSettings();
    const result = resolveProviderProbeAuthorization(withSavedSecretMaterializer({
      request: {
        connectionId,
        machineId: 'machine-a',
        endpointTemplateId: 'responses',
        endpointUrl: 'https://gateway.example/v1',
        protocol: 'openai-responses',
        path: '/models',
        parser: 'openai-models',
        probeRequestFingerprint: createProviderProbeRequestFingerprintV1({
          method: 'GET', endpointUrl: 'https://gateway.example/v1', path: '/models',
          parser: 'openai-models', publicHeaders: {},
        }),
      },
      accountSettings: accountSettings(settings),
      providerSettings: settings,
      registry,
      dnsEvidenceByEndpointUrl: dns,
    }));

    expect(result).toMatchObject({
      ok: true,
      ticket: {
        connectionId,
        connectionRevision: 7,
        endpointTemplateId: 'responses',
        selectedSecretBindingId: 'secret-a',
      },
      credentialRef: { reference: { kind: 'apiKey', secretId: 'secret-a' }, transport: { id: 'bearer' } },
      observationAuthorizationFingerprint: expect.stringMatching(/^observation-authorization:v1:/),
    });
    expect(JSON.stringify(result)).not.toContain('secret-value');
  });

  it.each([
    {
      label: 'an undeclared path and parser request',
      path: '/other-models',
      parser: 'ollama-tags' as const,
      fingerprintPath: '/other-models',
      fingerprintParser: 'ollama-tags' as const,
    },
    {
      label: 'a supplied fingerprint that does not match the declared request',
      path: '/models',
      parser: 'openai-models' as const,
      fingerprintPath: '/different',
      fingerprintParser: 'openai-models' as const,
    },
  ])('refuses $label before returning a credential reference', ({ path, parser, fingerprintPath, fingerprintParser }) => {
    const settings = grantedSettings();
    const result = resolveProviderProbeAuthorization(withSavedSecretMaterializer({
      request: {
        connectionId,
        machineId: 'machine-a',
        endpointTemplateId: 'responses',
        endpointUrl: 'https://gateway.example/v1',
        protocol: 'openai-responses',
        path,
        parser,
        probeRequestFingerprint: createProviderProbeRequestFingerprintV1({
          method: 'GET',
          endpointUrl: 'https://gateway.example/v1',
          path: fingerprintPath,
          parser: fingerprintParser,
          publicHeaders: {},
        }),
      },
      accountSettings: accountSettings(settings),
      providerSettings: settings,
      registry,
      dnsEvidenceByEndpointUrl: dns,
    }));

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'provider_probe_authorization_invalid' },
    });
    expect(result).not.toHaveProperty('credentialRef');
  });

  it('fails closed instead of choosing the first of multiple matching probe transports', () => {
    const ambiguousDefinition = ProviderContributionV1Schema.parse({
      ...definition,
      credential: {
        ...definition.credential,
        transports: [
          ...definition.credential!.transports,
          {
            id: 'second-bearer',
            protocols: ['openai-responses'],
            uses: ['probe'],
            destination: { kind: 'httpHeader', name: 'x-api-key', format: 'raw' },
          },
        ],
      },
    });
    const ambiguousRegistry = {
      providersByContributionKey: new Map([[canonicalContributionKey, { ...contribution, definition: ambiguousDefinition }]]),
    };
    const initial = providerSettings();
    const ungranted = resolveProviderConnectionForMachine({
      connectionId,
      machineId: 'machine-a',
      providerSettings: initial,
      registry: ambiguousRegistry,
      dnsEvidenceByEndpointUrl: dns,
    });
    if (ungranted.status !== 'resolved') throw new Error('Expected ambiguous connection');
    const settings = ProviderSettingsV1Schema.parse({
      ...initial,
      accountGrants: [{
        v: 1,
        connectionId,
        connectionSecurityFingerprint: ungranted.record.connectionSecurityFingerprint,
        confirmedAt: 1,
      }],
      secretBindingsByConnectionId: { pc_gateway: { account: { apiKey: 'secret-a' } } },
    });
    const result = resolveProviderProbeAuthorization(withSavedSecretMaterializer({
      request: {
        connectionId,
        machineId: 'machine-a',
        endpointTemplateId: 'responses',
        endpointUrl: 'https://gateway.example/v1',
        protocol: 'openai-responses',
        path: '/models',
        parser: 'openai-models',
        probeRequestFingerprint: createProviderProbeRequestFingerprintV1({
          method: 'GET', endpointUrl: 'https://gateway.example/v1', path: '/models',
          parser: 'openai-models', publicHeaders: {},
        }),
      },
      accountSettings: accountSettings(settings),
      providerSettings: settings,
      registry: ambiguousRegistry,
      dnsEvidenceByEndpointUrl: dns,
    }));

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'provider_credential_transport_unavailable' },
    });
  });
});

describe('provider model-load authorization resolver', () => {
  const localContributionKey = 'happier.provider.lmstudio/lmstudio';
  const canonicalLocalContributionKey = 'happier.provider.lmstudio/lmstudio';
  const localDefinition = ProviderContributionV1Schema.parse({
    v: 1,
    id: 'lmstudio',
    name: 'LM Studio',
    kind: 'local',
    endpointTemplates: [{
      id: 'openai',
      protocol: 'openai-chat',
      localUrlCandidates: ['http://127.0.0.1:1234/'],
      capabilities: {
        streaming: 'unknown', toolRoundTrips: 'unknown',
        statefulResponses: 'unknown', reasoningControls: 'unknown',
      },
    }],
    credential: {
      kind: 'apiKey',
      required: false,
      transports: [{
        id: 'management-bearer',
        protocols: ['openai-chat'],
        uses: ['management'],
        destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
      }],
    },
    catalog: {
      source: 'probe',
      manualModelPolicy: 'allowed',
      probes: [{ endpointTemplateId: 'openai', path: '/api/v1/models', parser: 'lmstudio-native-models', reportsModelLoadState: true }],
    },
    modelLoad: {
      endpointTemplateId: 'openai',
      path: '/api/v1/models/load',
      request: 'json-model-id-v1',
      confirmation: 'refresh-catalog-load-state',
      preflightPolicy: 'advisory',
    },
  });
  const localContribution: ResolvedProviderContribution = {
      provenance: 'external',
      source: { kind: 'path' },
      pluginId: 'happier.provider.lmstudio',
      identity: { pluginId: 'happier.provider.lmstudio', localId: 'lmstudio' },
      definition: localDefinition,
  };
  const localRegistry = {
    providersByContributionKey: new Map([[canonicalLocalContributionKey, localContribution]]),
  };

  function localGrantedSettings(): ProviderSettingsV1 {
    const initial = ProviderSettingsV1Schema.parse({
      ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: [{
        v: 1,
        id: 'pc_local',
        source: { kind: 'contribution', contributionKey: localContributionKey },
        role: 'default',
        displayName: 'LM Studio',
        displayNameMode: 'automatic',
        revision: 11,
        createdAt: 1,
        updatedAt: 1,
      }],
    });
    const resolution = resolveProviderConnectionForMachine({
      connectionId: 'pc_local',
      machineId: 'machine-a',
      providerSettings: initial,
      registry: localRegistry,
      dnsEvidenceByEndpointUrl: new Map(),
    });
    if (resolution.status !== 'resolved') throw new Error('Expected local connection');
    const grant = {
      v: 1 as const,
      machineId: 'machine-a',
      connectionId: ProviderConnectionIdSchema.parse('pc_local'),
      endpointSetFingerprint: resolution.record.endpointSetFingerprint,
      connectionSecurityFingerprint: resolution.record.connectionSecurityFingerprint,
      confirmedAt: 1,
    };
    expect(createProviderMachineGrantFingerprintV1(grant)).toMatch(/^machine-grant:v1:/);
    return ProviderSettingsV1Schema.parse({ ...initial, machineGrants: [grant] });
  }

  it('authorizes only a trusted local contribution descriptor and exact management transport', async () => {
    const settings = localGrantedSettings();
    const snapshot: ActiveAccountSettingsSnapshot = {
      source: 'none', settings: AccountSettingsSchema.parse({}), settingsVersion: 0, loadedAtMs: 0, settingsSecretsReadKeys: [],
    };
    const result = await resolveProviderModelLoadAuthorization({
      request: { connectionId: 'pc_local', machineId: 'machine-a', modelId: 'model-a' },
      snapshot,
      admitCredential: (connection, additionalCredentials) => admitRuntimeProviderSavedSecret({
        connection, providerSettings: settings, snapshot, getAccountSettingsSnapshot: () => snapshot,
        lifetime: createProviderOperationLifetime({}), additionalCredentials,
      }),
      providerSettings: settings,
      registry: localRegistry,
      dnsEvidenceByEndpointUrl: new Map(),
    });

    expect(result).toMatchObject({
      status: 'authorized',
      authorization: {
        source: 'trusted_local_contribution',
        descriptor: { endpointTemplateId: 'openai', path: '/api/v1/models/load' },
        endpoint: { endpointTemplateId: 'openai', endpointUrl: 'http://127.0.0.1:1234/' },
        ticket: { connectionId: 'pc_local', connectionRevision: 11, machineId: 'machine-a', modelId: 'model-a' },
        credentialRef: null,
      },
    });
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('returns unavailable without minting a fake trusted-local authorization for non-local sources', async () => {
    const settings = grantedSettings();
    await expect(resolveProviderModelLoadAuthorization({
      request: { connectionId, machineId: 'machine-a', modelId: 'model-a' },
      snapshot: { source: 'none', settings: AccountSettingsSchema.parse({}), settingsVersion: 0, loadedAtMs: 0, settingsSecretsReadKeys: [] },
      admitCredential: async () => { throw new Error('Expected unsupported Provider'); },
      providerSettings: settings,
      registry,
      dnsEvidenceByEndpointUrl: dns,
    })).resolves.toEqual({ status: 'unavailable' });
  });
});
