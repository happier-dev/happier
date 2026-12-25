import { onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createRequesterCurrentnessSocketHarness, type RequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { prepareRequesterSessionBootstrap, type AdmittedRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { installAxiosRequestMethodAdapter } from '@/testkit/http/axiosAdapter';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { readStoredCredentialsForServerId, writeStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import type { FeaturesResponse, MachineInstallationIdentityV1 } from '@happier-dev/protocol';
import type { McpServerCatalogV1 } from '@happier-dev/protocol';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { PromptLibraryCatalogKeyV1Schema, PromptLibraryRowMutationV1Schema, type PromptLibraryContentV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';

export type ProjectSessionRuntimeFixture = Readonly<{
  directory: string;
  signal: AbortSignal;
  readonly bootstrap: AdmittedRequesterSessionBootstrap;
  createBootstrap(): Promise<AdmittedRequesterSessionBootstrap>;
  storedTerminalSignIn: StoredCredentials | null;
  installation: MachineInstallationIdentityV1;
  channel: RequesterCurrentnessSocketHarness;
  isHomeCurrent(): boolean;
  retire(): void;
  mutatePromptLibraryRow(key: string, body: unknown): unknown;
}>;

/** Real ordinary Session admission; only Home endpoints are substituted. */
export async function createProjectSessionRuntimeFixture(options: Readonly<{
  registerCleanup?: (cleanup: () => void | Promise<void>) => void;
  serverId?: string; serverUrl?: string; accountSettings?: Readonly<Record<string, unknown>>; boundSessionId?: string;
  credentials?: StoredCredentials;
  storeTerminalSignIn?: boolean;
  accountId?: string;
  homeServerIdentityId?: string;
  /** `admitted` starts the requester with that Machine admission, as a Machine start does. */
  machineAccess?: Readonly<{ custodianAccountId: string; role: 'use' | 'manage'; admitted?: true }>;
  agentIsolationEnabled?: boolean;
  mcpCatalog?: McpServerCatalogV1;
  homeFeatures?: FeaturesResponse;
  additionalAccountCredentials?: readonly StoredCredentials[];
  readAdditionalHttpResponse?: (url: string, request: import('axios').AxiosRequestConfig | undefined) => Promise<Readonly<{ status: number; data: unknown }> | undefined>;
}> = {}): Promise<ProjectSessionRuntimeFixture> {
  const accountId = options.accountId ?? 'requester';
  const serverId = options.serverId ?? 'session-home';
  const serverUrl = options.serverUrl ?? 'https://session-home.test';
  const credentials = options.credentials ?? {
    token: `e30.${Buffer.from(JSON.stringify({
      sub: accountId,
      ...(options.storeTerminalSignIn ? { provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } } : {}),
    })).toString('base64url')}.signature`,
    encryption: null,
  };
  const mcpCatalog = options.mcpCatalog ? McpServerCatalogV1Schema.parse(options.mcpCatalog) : undefined;
  const lifetime = new AbortController();
  const registerCleanup = options.registerCleanup ?? onTestFinished;
  registerCleanup(() => lifetime.abort());
  const directory = await mkdtemp(join(tmpdir(), 'project-session-runtime-'));
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL']);
  // A daemon service may still finish its last write here.
  registerCleanup(async () => { env.restore(); reloadConfiguration();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  env.patch({ HAPPIER_HOME_DIR: directory,
    ...(options.serverId ? { HAPPIER_ACTIVE_SERVER_ID: options.serverId } : {}),
    ...(options.serverUrl ? { HAPPIER_SERVER_URL: options.serverUrl } : {}) });
  reloadConfiguration();
  if (options.homeServerIdentityId) {
    await seedTestServerProfile({ id: serverId, homeId: options.homeServerIdentityId, serverUrl });
  }
  let storedTerminalSignIn: StoredCredentials | null = null;
  if (options.storeTerminalSignIn) {
    await writeStoredCredentialsForServerId(serverId, credentials);
    storedTerminalSignIn = await readStoredCredentialsForServerId(serverId);
    if (!storedTerminalSignIn) throw new Error('Stored Account credentials unavailable');
  }
  const installation = await readOrCreateInstallationIdentity();
  const channel = await createRequesterCurrentnessSocketHarness();
  registerCleanup(() => channel.close());
  registerCleanup(installAxiosRequestMethodAdapter());
  let current = true;
  const promptRows = new Map<string, { revision: number; content: PromptLibraryContentV1 | null }>();
  const mutatePromptLibraryRow = (rawKey: string, body: unknown) => {
    const key = PromptLibraryCatalogKeyV1Schema.parse(rawKey);
    const mutation = PromptLibraryRowMutationV1Schema.parse(body);
    if (mutation.content?.t === 'plain' && mutation.content.v.key !== key) throw new Error('Prompt row key mismatch');
    const existing = promptRows.get(key);
    if ((existing?.revision ?? 'absent') !== mutation.expectedRevision)
      return { status: 'conflict', revision: existing?.revision ?? -1 };
    if (mutation.sourceSettingsVersion !== undefined && mutation.sourceSettingsVersion !== 0)
      return { status: 'settings-conflict', revision: 0 };
    const revision = (existing?.revision ?? 0) + 1;
    promptRows.set(key, { revision, content: mutation.content });
    return { status: 'updated', revision, cursor: revision };
  };
  const machineAccess: NonNullable<typeof options.machineAccess> = options.machineAccess ?? { custodianAccountId: accountId, role: 'manage' };
  const nativeFetch = globalThis.fetch;
  const fetchHome = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    // The composed seed fixture owns its listening port and real transfer HTTP.
    if (url.hostname === '127.0.0.1' && url.pathname.startsWith('/machine-transfers/')) return await nativeFetch(input, init);
    const path = url.pathname;
    if (options.homeFeatures && url.origin === new URL(serverUrl).origin
      && (path === '/v1/features' || path === '/v1/features/authenticated')) {
      return Response.json(options.homeFeatures);
    }
    if (path === '/v1/account/profile') return Response.json({ id: accountId });
    throw new Error(`Unexpected Home fetch: ${path}`);
  });
  registerCleanup(() => fetchHome.mockRestore());
  const getHome = vi.spyOn(axios, 'get').mockImplementation(async (url: string, requestOptions) => {
    const supplied = await options.readAdditionalHttpResponse?.(url, requestOptions);
    if (supplied !== undefined) return supplied;
    if (url.endsWith('/v1/account/profile')) {
      const additional = options.additionalAccountCredentials?.find(credentials => requestOptions?.headers?.Authorization === `Bearer ${credentials.token}`);
      return { status: 200, data: { id: additional ? readAccountIdFromToken(additional.token) : accountId } };
    }
    if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: options.accountSettings ?? {} }, version: 0 } };
    if (url.endsWith('/v1/account/entity-rows/prompt-library')) return { status: 200, data: { status: 'listed',
      rows: [...promptRows].map(([key, row]) => ({ key, ...row })) } };
    if (url.endsWith('/v1/account/entity-rows/mcp')) return { status: 200, data: mcpCatalog
      ? { status: 'present', revision: 1, content: { t: 'plain', v: mcpCatalog } } : { status: 'absent' } };
    const sessionId = new URL(url).pathname.match(/^\/v2\/sessions\/([^/]+)$/u)?.[1];
    if (sessionId) return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId,
      encryptionMode: 'plain', metadata: JSON.stringify(createTestMetadata({ machineId: 'machine', path: directory })), dataEncryptionKey: null, share: null }) } };
    if (options.boundSessionId && new URL(url).pathname === `/v1/access-keys/${options.boundSessionId}/machine`) {
      return { status: 200, data: { accessKey: { sessionId: options.boundSessionId, machineId: 'machine',
        data: 'session-machine-control:fixture' } } };
    }
    if (new URL(url).pathname === '/v1/machines/machine/access') return { status: current ? 200 : 403, data: current
      ? MachineAccessGrantsListResponseV1Schema.parse({ machineId: 'machine', custodian: { accountId: machineAccess.custodianAccountId, displayName: 'Requester' },
        access: { custodian: { accountId: machineAccess.custodianAccountId, displayName: 'Requester' }, role: machineAccess.role, resourceMode: 'plain', accessState: 'ready',
          ...(new URL(url).searchParams.has('includeAccessClass') ? { effectiveAccessClass: 'full' as const } : {}) },
        canManage: machineAccess.role === 'manage', grants: [], ownDirectGrant: false, ownAccessSources: [] })
      : { kind: 'refused', code: 'access_denied' } };
    if (url.endsWith('/v1/machines/machine')) return { status: 200, data: { machine: {
      id: 'machine', managedMachineRef: null, installationId: installation.installationId, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
      access: { custodian: { accountId: machineAccess.custodianAccountId, displayName: 'Requester' },
        role: machineAccess.role, resourceMode: 'plain', accessState: 'ready' },
      metadataVersion: 1, daemonStateVersion: 0, daemonState: null,
      metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', homeDir: '/home/user',
        happyCliVersion: 'test', happyHomeDir: '/home/user/.happier',
        ...(options.agentIsolationEnabled !== undefined ? { agentIsolation: { enabled: options.agentIsolationEnabled } } : {}) }),
    } } };
    if (new URL(url).pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
    throw new Error(`Unexpected Home read: ${new URL(url).pathname}`);
  });
  registerCleanup(() => getHome.mockRestore());
  let currentBootstrap: Awaited<ReturnType<typeof prepareRequesterSessionBootstrap>> = null;
  const createBootstrap = async () => {
    const prepared = await prepareRequesterSessionBootstrap({ ownRequestEvidence: { kind: 'admitted' }, credentials,
      attribution: { serverId, accountId, machineId: 'machine', installationId: installation.installationId },
      ...(machineAccess.admitted ? { machineAdmission: { actorAccountId: accountId,
        custodianAccountId: machineAccess.custodianAccountId, role: machineAccess.role } } : {}),
      boundary: { serverId, serverHttpBaseUrl: serverUrl, happyHomeDir: directory },
      ...(options.homeServerIdentityId ? { homeServerIdentityId: options.homeServerIdentityId } : {}),
      ...(options.boundSessionId ? { boundSessionId: options.boundSessionId } : {}),
      verifyMachineAdmissionCurrent: async () => current });
    if (!prepared) throw new Error('Session admission failed');
    registerCleanup(prepared.cleanupOnFailure);
    // This fixture supplied the Home at the original admission. Persist its
    // exact bound birth before a separately started daemon recovers custody.
    if (options.boundSessionId && options.homeServerIdentityId) {
      const bound = await prepared.admitted.bindExistingSession(options.boundSessionId);
      if (!bound) throw new Error('Original Session custody could not be retained');
      registerCleanup(bound.cleanup);
    }
    // Cold synchronous host setup shares this test's event loop with Home.
    // Finish both ends of the real upgrade before that work can exhaust Engine.IO's upgrade window.
    await channel.settleTransport();
    currentBootstrap = prepared;
    return prepared.admitted;
  };
  await createBootstrap();
  return { directory, signal: lifetime.signal, get bootstrap() {
    if (!currentBootstrap) throw new Error('Session admission unavailable');
    return currentBootstrap.admitted;
  }, createBootstrap, storedTerminalSignIn, installation, channel, isHomeCurrent: () => current, retire: () => { current = false; }, mutatePromptLibraryRow };
}
