import { connect } from 'node:net';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { onTestFinished, vi } from 'vitest';
import {
  IROH_MACHINE_ADMISSION_PATH,
  IROH_MACHINE_APPLICATION_CAPABILITY_HEADER,
  IROH_MACHINE_APPLICATION_PORT_HEADER,
  IROH_MACHINE_REMOTE_ENDPOINT_HEADER,
} from '@happier-dev/iroh-native/node';
import { encodeProviderBrokerAuthorityV1, formatSharedSavedSecretRefV1, type SignedProviderBrokerModelRouteGrantV1 } from '@happier-dev/protocol';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import type { IrohProviderBrokerHandshake } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { ProviderContributionV1Schema } from '@happier-dev/protocol/providers/contributions';
import type { ManagedServiceResponse } from '@happier-dev/plugin-sdk/managed-services';

import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import type { ResolvedProviderContribution } from '@/plugins/projection/registry/types';
import type { ProviderContributionRegistryView } from '@/providers/registry';
import { createPeerMediationLoopbackApp } from '@/daemon/peer/mediation/loopback/server';
import type { DirectRouteGrantTrustRoot } from '@/daemon/peer/mediation/verifyRouteGrantSignature';
import type { DaemonProviderBrokerRuntime } from './daemonProviderBrokerRuntime';
import * as persistence from '@/persistence';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot,
  type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

/** Use the real Account and Saved Secret owners with a simulated Home and credential store. */
export function installBrokerSavedSecretHome(
  token: string,
  readSnapshot: () => ActiveAccountSettingsSnapshot,
): void {
  const { publicKey, secretKey: machineKey } = tweetnacl.box.keyPair();
  const scopeKey = resolveAccountSettingsScopeKeyForToken(token);
  const initial = readSnapshot();
  if (initial.scopeKey !== scopeKey) throw new Error('Saved Secret fixture scope must match its credentials');
  setActiveAccountSettingsSnapshot({ ...initial, savedSecretResources: [] });
  const credentials = vi.spyOn(persistence, 'readStoredCredentials')
    .mockResolvedValue({ token, encryption: { type: 'dataKey', machineKey, publicKey } });
  const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    if (!String(url).endsWith('/v1/account/saved-secrets/resources/materials')
      || config?.headers?.Authorization !== `Bearer ${token}`) throw new Error('Unexpected Saved Secret Home request');
    const resources = (readSnapshot().savedSecretResources ?? []).map(resource => ({
      resourceId: resource.resourceId,
      encryptionMode: resource.encryptionMode,
      storedContent: resource.storedContent,
      recipientEnvelope: resource.resourceDataKey ? {
        encryptedDataKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'saved-secret', suite: 'legacy',
          dataKey: resource.resourceDataKey, recipientPublicKey: publicKey, randomBytes: tweetnacl.randomBytes })).toString('base64'),
        recipientContentPublicKeyFingerprint: 'broker-test-content-key',
      } : null,
      entry: { ref: formatSharedSavedSecretRefV1(resource.resourceId), source: 'shared_resource',
        relationship: resource.relationship ?? 'owner', name: resource.displayName, kind: resource.kind,
        ownerAccountId: resource.ownerAccountId, revision: resource.revision, materialStatus: resource.materialStatus,
        capabilities: { use: resource.capabilities?.use ?? true, rename: false, rotate: false, manageAccess: false, delete: false } },
    }));
    return { status: 200, data: { resources } };
  });
  onTestFinished(() => {
    get.mockRestore();
    credentials.mockRestore();
    resetActiveAccountSettingsSnapshotForTests();
  });
}

export async function admitProviderBrokerTestStream(
  runtime: DaemonProviderBrokerRuntime,
  handshake: IrohProviderBrokerHandshake,
  trustRoots: readonly DirectRouteGrantTrustRoot[],
  nowMs: number,
): Promise<{ port: number; localCapability: string }> {
  const { target, initiator } = handshake.authority.payload;
  const app = createPeerMediationLoopbackApp({
    nowMs: () => nowMs,
    expected: { accountId: target.custodianAccountId, machineId: target.machineId,
      flowKind: 'bounded_transfer', routeKind: 'loopback_direct', endpointFingerprint: 'unused' },
    trustRoots,
    irohMachineAdmission: { localEndpointId: target.endpointId, role: 'acceptor', allowedFlows: [],
      resolveApplicationTarget: () => null,
      resolveProviderBrokerApplicationTarget: runtime.resolveProviderBrokerApplicationTarget },
  });
  try {
    const response = await app.inject({ method: 'POST', url: IROH_MACHINE_ADMISSION_PATH,
      headers: { [IROH_MACHINE_REMOTE_ENDPOINT_HEADER]: initiator.endpointId }, payload: handshake });
    if (response.statusCode !== 204) throw new Error(`Broker carrier admission returned ${response.statusCode}`);
    return {
      port: Number(response.headers[IROH_MACHINE_APPLICATION_PORT_HEADER.toLowerCase()]),
      localCapability: String(response.headers[IROH_MACHINE_APPLICATION_CAPABILITY_HEADER.toLowerCase()]),
    };
  } finally {
    await app.close();
  }
}

/** Consume the SDK's reader boundary without assuming a native Web stream. */
export async function readProviderBrokerResponseBody(body: ManagedServiceResponse['body']): Promise<Uint8Array<ArrayBuffer>> {
  if (!body) return Buffer.alloc(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

/** Declared gateway fixture: the real registry/projection owners are exercised. */
export function createBrokerProviderRegistry(): ProviderContributionRegistryView {
  const identity = { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' };
  const endpointTemplates = [
    { id: 'cliproxyapi-openai-responses', protocol: 'openai-responses' },
    { id: 'cliproxyapi-openai-chat', protocol: 'openai-chat' },
    { id: 'cliproxyapi-anthropic', protocol: 'anthropic' },
  ];
  const definition = ProviderContributionV1Schema.parse({
    v: 1, id: identity.localId, name: 'Managed gateway', kind: 'aggregator',
    endpointTemplates: endpointTemplates.map((endpoint) => ({
      ...endpoint, baseUrl: endpoint.protocol === 'anthropic' ? 'http://127.0.0.1:8317' : 'http://127.0.0.1:8317/v1',
      capabilities: { streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'unknown', reasoningControls: 'supported' },
    })),
    catalog: { source: 'manual', manualModelPolicy: 'allowed' },
    connectedAccounts: [
      { purpose: 'openai-upstream', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
        title: { key: 'managedPurpose.openai.title', fallback: 'Use OpenAI upstream account' }, required: false,
        materializationKinds: ['httpHeaders'], endpointTemplateIds: endpointTemplates.map((endpoint) => endpoint.id) },
      { purpose: 'anthropic-upstream', service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' },
        materializationKinds: ['httpHeaders'], endpointTemplateIds: endpointTemplates.map((endpoint) => endpoint.id) },
    ],
    managedRuntime: {
      kind: 'managed', sourceEnvelopeTransport: 'cpx-v1', endpointTemplateIds: endpointTemplates.map((endpoint) => endpoint.id),
    },
  });
  const provider: ResolvedProviderContribution = {
    identity, pluginId: identity.pluginId, definition, provenance: 'external', source: { kind: 'path' },
  };
  return createResolvedContributionRegistry({ providers: [provider] });
}

export async function requestThroughApplicationTarget(input: Readonly<{
  port: number;
  localCapability: string;
  /** An Agent-supplied bearer. The target must never treat it as authority. */
  authority?: SignedProviderBrokerModelRouteGrantV1;
  /** Overrides the default small JSON body; used to probe the ingress limit. */
  body?: string;
  path?: string;
  method?: 'GET' | 'POST';
  headers?: Readonly<Record<string, string>>;
  onData?: (chunk: Buffer) => void;
}>): Promise<string> {
  const body = input.method === 'GET' ? '' : input.body ?? JSON.stringify({ model: 'gpt-5', messages: [{ role: 'user', content: 'hello' }] });
  const request = [
    `${input.method ?? 'POST'} ${input.path ?? '/v1/chat/completions'} HTTP/1.1`,
    'Host: 127.0.0.1',
    ...(input.authority ? [`Authorization: Bearer ${encodeProviderBrokerAuthorityV1(input.authority)}`] : []),
    'X-Provider-Request: retained',
    'X-Remove: connection-scoped',
    ...Object.entries(input.headers ?? {}).map(([name, value]) => `${name}: ${value}`),
    'Connection: close, X-Remove',
    'Content-Type: application/json',
    `Content-Length: ${Buffer.byteLength(body)}`,
    '',
    body,
  ].join('\r\n');

  return await new Promise<string>((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port: input.port });
    const chunks: Buffer[] = [];
    socket.once('connect', () => {
      socket.write(input.localCapability, 'ascii');
      // Keep the response half open. The client requested `Connection: close`,
      // so the application owns closing only after the streamed result lands.
      socket.write(request, 'utf8');
    });
    socket.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      input.onData?.(chunk);
    });
    socket.once('error', reject);
    socket.once('close', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}
