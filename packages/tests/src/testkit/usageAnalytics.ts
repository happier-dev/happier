import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

import {
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  createPlainSessionOwnerMetadataEnvelopeV1,
  createSessionOwnerMetadataV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
  encodePlainMachineStoredContent,
  FeaturesResponseSchema,
  formatRecoveryKey,
  MACHINE_PLAIN_DATA_KEY_MARKER,
  projectSessionSharedMetadataV1,
  sealSessionOwnerMetadataEnvelopeV1,
  SessionTurnMutationV1Schema,
  UsageEventIngestRequestSchema,
  type UsageEventIngestRequest,
} from '@happier-dev/protocol';
import {
  ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
  AccountEncryptionCurrentnessResponseSchema,
  AccountEncryptionModeResponseSchema,
} from '@happier-dev/protocol/account/encryptionMode';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { AccountPqEnrollmentMutationResponseV1Schema } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import {
  PROJECT_ACCOUNT_ROWS_ROUTE_V1,
  ProjectAccountRowMutationRequestV1Schema,
  ProjectAccountRowMutationResponseV1Schema,
} from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import {
  USAGE_NATIVE_EVENT_INGEST_BATCH_PATH,
  UsageAnalyticsQueryResponseSchema,
  UsageNativeEventIngestBatchResponseSchema,
} from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import tweetnacl from 'tweetnacl';

import type { TestAuth, TestSigningAuth } from './auth';
import { fetchJson } from './http';
import { createMachineInstallationIdentityFixture, registerMachineIdentity } from './machineIdentity';
import { encryptDataKeyBase64 } from './rpcCrypto';
import { runStressTaskCountWithConcurrencyLimit } from './stress/scenarios/runStressTasksWithConcurrencyLimit';
import { seedUsageQaQuota } from './usageQa/seedUsageQaQuota';

// inputSpread sets how far one Session's input tokens wander. The wide spread drifts slowly, so weekly totals rise and
// fall; `steady` keeps them level, which is what a River needs before its inline labels can fit their bands.
export const USAGE_QA_PRESETS = {
  small: { days: 14, sessions: 16, outsideSessions: 4, inputSpread: 60_000 },
  scale: { days: 84, sessions: 800, outsideSessions: 200, inputSpread: 60_000 },
  steady: { days: 84, sessions: 800, outsideSessions: 200, inputSpread: 4_000 },
  census: { days: 30, sessions: 240, outsideSessions: 146_731, inputSpread: 60_000 },
} as const;

export function isUsageQaPreset(value: string): value is keyof typeof USAGE_QA_PRESETS {
  return Object.hasOwn(USAGE_QA_PRESETS, value);
}

const DAY = 86_400_000;
const MINUTE = 60_000;
const AGENTS = [
  { id: 'codex', model: 'gpt-5.4', inside: 'codex_app_server', outside: 'codex-native', backend: 'codex:app-server' },
  { id: 'claude', model: 'claude-sonnet-4-5', inside: 'claude_sdk', outside: 'claude-native', backend: 'claude:remote' },
  { id: 'opencode', model: 'openai/gpt-5-mini', inside: 'opencode-native-accounting', outside: 'opencode-native-accounting', backend: 'opencode:acp' },
  { id: 'muse', model: 'muse-spark-1.3-contributor', inside: 'muse-native-accounting', outside: 'muse-native-accounting', backend: 'muse:native' },
] as const;
const PROJECTS = ['Happier app', 'Design system', 'Billing service', 'Build scripts'];
const TASKS = ['Fix reconnect', 'Review rate limits', 'Simplify settings', 'Update onboarding'];
const CENSUS_NATIVE_ROOTS = 7;
// Reuse the native WAL integration probe's batch size for fixture ingestion.
const CENSUS_INGEST_BATCH_SIZE = 64;

export async function seedUsageQaAccount(input: Readonly<{
  baseUrl: string;
  auth: TestSigningAuth | TestAuth;
  accountId: string;
  preset: keyof typeof USAGE_QA_PRESETS;
  nowMs?: number;
  /** The computer sign-in of an enrolled Account: its Home registers a computer only through one, with keys sealed to the Account's own root. */
  terminal?: Pick<TestAuth, 'token'>;
}>) {
  const { baseUrl, auth, accountId, terminal } = input;
  const preset = USAGE_QA_PRESETS[input.preset];
  const census = input.preset === 'census';
  const nowMs = input.nowMs ?? Date.now();
  const headers = {
    Authorization: `Bearer ${auth.token}`,
    'Content-Type': 'application/json',
    ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
  };
  async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const endpoint = path.split('?')[0].replace(/(\/sessions\/)[^/]+\//u, '$1:id/');
    const response = await fetchJson<T>(baseUrl + path, {
      method, headers, redirect: 'error', body: body === undefined ? undefined : JSON.stringify(body),
    }).catch(cause => {
      throw new Error(`Usage QA ${method} ${endpoint} did not complete`, { cause });
    });
    if (response.status !== 200) {
      throw new Error(`Usage QA ${method} ${endpoint} failed (status=${response.status} ${JSON.stringify(response.data)?.slice(0, 200)})`);
    }
    return response.data;
  }

  const profile = await request<{ id?: unknown }>('/v1/account/profile');
  if (!accountId || profile?.id !== accountId) {
    throw Object.assign(new Error('Usage QA seed credential does not match the admitted Account'), {
      code: 'fixture_account_identity_mismatch',
    });
  }
  const account = AccountEncryptionModeResponseSchema.parse(await request<unknown>('/v1/account/encryption'));
  const features = FeaturesResponseSchema.parse(await request<unknown>('/v1/features'));
  const serverId = features.capabilities.serverIdentity.serverIdentityId;
  if (!serverId) throw new Error('Usage QA Home did not return its identity');
  const material = account.mode === 'e2ee' && 'accountMachineKey' in auth
    ? { type: 'dataKey' as const, machineKey: auth.accountMachineKey, contentRoot: deriveAccountContentRootV2(auth.accountSigningSeed) }
    : null;
  if (account.mode === 'e2ee' && !material) throw new Error('Usage QA missing Account content key');
  const currentness = AccountEncryptionCurrentnessResponseSchema.parse(await request<unknown>(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1));
  if (currentness.mode !== account.mode) throw new Error('Usage QA Account mode changed during provisioning');
  if (currentness.mode === 'e2ee' && currentness.accountScopedWriteV2At === undefined) {
    throw new Error('Usage QA Home did not return the Account write policy');
  }
  const writePolicy = admitAccountWritePolicy({ mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null });
  const recipientPublicKey = material ? tweetnacl.box.keyPair.fromSecretKey(material.machineKey).publicKey : null;
  function encryptedContent(value: unknown, purpose: 'machine' | 'session', publicKey: Uint8Array) {
    const key = randomBytes(32);
    return {
      key,
      ciphertext: encryptDataKeyBase64(value, key),
      envelope: Buffer.from(sealOwnResourceDataKeyEnvelopeV1({ purpose, dataKey: key, randomBytes,
        ...(terminal && material ? { contentRoot: material.contentRoot } : { predecessorPublicKey: publicKey }) })).toString('base64'),
    };
  }
  const homeDir = '/home/qa';
  const machineMetadata = {
    host: 'usage-qa-studio', displayName: 'Usage QA Studio', platform: 'linux', homeDir,
    happyHomeDir: `${homeDir}/.happier`, happyCliVersion: '0.0.0-qa-bed-fixture',
  };
  const encryptedMachine = recipientPublicKey && encryptedContent(machineMetadata, 'machine', recipientPublicKey);
  const enrollment = terminal && material ? AccountPqEnrollmentMutationResponseV1Schema.parse(
    await request('/v1/account/encryption', 'PATCH', { operation: 'prepare_pq_enrollment' })) : null;
  const accountKey = enrollment?.status === 'enrolled' ? Buffer.from(enrollment.enrollment.binding.xWingDraft11Pk, 'base64url') : null;
  const machine = await registerMachineIdentity({
    baseUrl, token: (terminal ?? auth).token, installation: createMachineInstallationIdentityFixture(),
    compatibilityHeaders: { ...headers, Authorization: `Bearer ${(terminal ?? auth).token}` },
    metadata: encryptedMachine?.ciphertext ?? encodePlainMachineStoredContent(machineMetadata),
    dataEncryptionKey: encryptedMachine?.envelope ?? MACHINE_PLAIN_DATA_KEY_MARKER,
    // An enrolled Account's Home admits a computer only under that Account's current key.
    ...(accountKey ? { contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(accountKey) } : {}),
  });
  if (machine.status !== 200 || machine.machine?.id !== machine.machineId) throw new Error(`Usage QA Machine registration failed (status=${machine.status} ${JSON.stringify(machine.data).slice(0, 200)})`);
  const { machineId } = machine;
  const projectLabels = census ? [...PROJECTS, 'Usage research', 'Release tooling'] : PROJECTS;
  const workspaces = projectLabels.map(label => {
    const rootPath = `${homeDir}/code/${label.toLowerCase().replaceAll(' ', '-')}`;
    return {
      id: randomUUID(), serverId, machineId, label, rootPath, createdAtMs: nowMs - preset.days * DAY,
      projectKey: createHash('sha256').update(rootPath).digest('hex'),
    };
  });
  const cipher = createProjectAccountRowCipherV1({ mode: account.mode, writePolicy, material, randomBytes });
  const workspaceRows = workspaces.map(value => ({
    key: { kind: 'workspace-ref' as const, serverId, id: value.id },
    value,
  }));
  const projects = ProjectAccountRowMutationResponseV1Schema.parse(await request(
    `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`, 'POST', ProjectAccountRowMutationRequestV1Schema.parse({
      topologyChange: true, expectedRefs: [],
      mutations: [...workspaceRows, { key: { kind: 'relationship-graph' as const }, value: { relationships: [] } }]
        .map(row => ({ key: row.key, expectedRevision: 'absent', content: cipher.seal(row) })),
    }),
  ));
  if (projects.status !== 'updated') throw new Error(`Usage QA Project rows refused (status=${projects.status})`);

  function observationContext(ordinal: number, population: number) {
    const root = ordinal % CENSUS_NATIVE_ROOTS;
    const agent = AGENTS[census ? root % 2 : ordinal % AGENTS.length];
    const workspace = workspaces[Math.floor(ordinal / (census ? 2 : AGENTS.length)) % workspaces.length];
    const day = Math.floor(ordinal * preset.days / population);
    const start = nowMs - day * DAY - (60 + (ordinal * 37) % 600) * MINUTE;
    const duration = (5 + (ordinal * 7) % 40) * MINUTE;
    return { ordinal, root, agent, workspace, start, duration };
  }

  function buildObservation(
    context: ReturnType<typeof observationContext>,
    identity: { sessionId: string } | { nativeSessionKey: string; link?: UsageEventIngestRequest['nativeSessionLink'] },
    turnId: string,
  ) {
    const { ordinal, root, agent, workspace, start, duration } = context;
    const inputTokens = 700 + (ordinal * 371) % preset.inputSpread;
    const output = 100 + (ordinal * 137) % 5_000;
    const cacheRead = ordinal % 5 === 0 ? 500 : 0;
    const total = inputTokens + output + cacheRead;
    const observedAt = start + duration - 1;
    const native = 'nativeSessionKey' in identity;
    return UsageEventIngestRequestSchema.parse({
      ...(native ? {
        subject: { kind: 'native', machineId, agent: { pluginId: `happier.agent.${agent.id}`, localId: agent.id },
          sourceRootKey: census ? `usage-qa-native-${root}` : 'usage-qa-native', nativeSessionKey: identity.nativeSessionKey },
        ...(identity.link ? { nativeSessionLink: identity.link } : {}),
        accounting: { status: 'available', historyComplete: true, inputIncludesCache: false, outputIncludesReasoning: false },
      } : {
        sessionId: identity.sessionId,
        metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true, asOfMs: observedAt,
          inputIncludesCache: false, outputIncludesReasoning: false } },
      }),
      externalKey: turnId, turnId, observedAt, agentId: agent.id, machineId,
      backendMode: agent.backend, modelId: agent.model, projectKey: workspace.projectKey, workspaceId: workspace.id,
      source: native ? agent.outside : agent.inside, scope: 'turn_delta', isCumulative: false,
      context: { usedTokens: inputTokens + cacheRead, windowTokens: 200_000 },
      tokens: { input: inputTokens, output, cacheRead, reasoning: 0, cacheWrite: 0, total },
      cost: {
        reportedUsd: ordinal % 4 === 1 ? total / 900_000 : null,
        estimatedUsd: null, currency: 'USD',
        billingContext: agent.id === 'muse' ? 'subscription_included' : 'api_usage',
      },
    });
  }

  const events = await runStressTaskCountWithConcurrencyLimit(
    preset.sessions + (census ? 0 : preset.outsideSessions),
    16,
    async index => {
      const outside = index >= preset.sessions;
      const ordinal = outside ? index - preset.sessions : index;
      const context = observationContext(ordinal, outside ? preset.outsideSessions : preset.sessions);
      const { agent, workspace: { label: project, rootPath: path }, start, duration } = context;
      const turnId = randomUUID();
      const sessionKey = randomUUID();
      if (outside) {
        const event = buildObservation(context, { nativeSessionKey: sessionKey }, turnId);
        await writeUsageEvent({ baseUrl, token: auth.token, request: event });
        return { total: event.tokens.total ?? 0 };
      }
      let sessionId: string | undefined;
      {
        const task = TASKS[Math.floor(ordinal / AGENTS.length + ordinal) % TASKS.length];
        const name = `${task} · ${project} ${ordinal + 1}`;
        const metadata = { name, path, homeDir, machineId, host: machineMetadata.host, flavor: agent.id };
        const encrypted = recipientPublicKey && encryptedContent(metadata, 'session', recipientPublicKey);
        const owner = createSessionOwnerMetadataV1({ metadata });
        if (!owner.ok) throw new Error('Usage QA Session metadata refused');
        const shared = projectSessionSharedMetadataV1({ metadata, agentState: null });
        const response = await request<{ session?: { id: string } }>('/v1/sessions', 'POST', {
          tag: sessionKey, encryptionMode: account.mode, metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
          sharedMetadata: { ciphertext: encrypted ? encryptDataKeyBase64(shared, encrypted.key) : JSON.stringify(shared) },
          ownerMetadata: material ? sealSessionOwnerMetadataEnvelopeV1({ material, writePolicy, randomBytes, ownerMetadata: owner.ownerMetadata })
            : createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata),
          agentState: null, dataEncryptionKey: encrypted ? encrypted.envelope : null,
        });
        sessionId = response.session?.id;
        if (!sessionId) throw new Error('Usage QA Session creation did not return an ID');
        for (const [action, observedAt] of [['begin', start], ['complete', start + duration]] as const) {
          const written = await request<{ applied: boolean }>(`/v1/sessions/${sessionId}/turns/mutations`, 'POST',
            SessionTurnMutationV1Schema.parse({ v: 1, sessionId, agentId: agent.id, turnId, action, observedAt, mutationId: randomUUID() }));
          if (!written.applied) throw new Error('Usage QA turn mutation not applied');
        }
        const messages = [
          { role: 'user', content: { type: 'text', text: `${task} in ${project}.` } },
          { role: 'agent', content: { type: 'output', data: { type: 'assistant', uuid: randomUUID(),
            message: { content: [{ type: 'text', text: 'Updated the implementation and verified the focused checks.' }] } } } },
        ];
        const imported = await request<{ imported: number }>(`/v2/sessions/${sessionId}/transcript/import`, 'POST', {
          items: messages.map((message, index) => {
            const at = index === 0 ? start : start + duration;
            return {
              localId: randomUUID(), messageRole: message.role,
              usageTimingV1: { v: 1, minMs: at, maxMs: at },
              content: encrypted ? { t: 'encrypted', c: encryptDataKeyBase64(message, encrypted.key) }
                : { t: 'plain', v: message },
            };
          }),
        });
        if (imported.imported !== messages.length) throw new Error('Usage QA transcript import was incomplete');
      }
      const requestBody = buildObservation(context, { sessionId }, turnId);
      await writeUsageEvent({ baseUrl, token: auth.token, request: requestBody });
      let nativeLink: UsageEventIngestRequest | undefined;
      if (census) {
        // The fixture owns synthetic identities. Claim each through the ordinary Session route.
        const externalIdentityTag = `direct:v1:${createHash('sha256').update(sessionKey).digest('hex')}`;
        await request(`/v2/sessions/${sessionId}`, 'PATCH', { externalIdentityTag });
        nativeLink = buildObservation(context, { nativeSessionKey: sessionKey, link: { sessionId, externalIdentityTag } }, randomUUID());
      }
      return { sessionId, total: requestBody.tokens.total ?? 0, duration, nativeLink };
    },
  );
  const sampleSession = events.find(event => event.sessionId);
  if (!sampleSession?.sessionId) throw new Error('Usage QA sample Session missing');
  let eventCount = events.length;
  let tokens = events.reduce((sum, event) => sum + event.total, 0);
  if (census) {
    const linkedEvents = events.flatMap(({ nativeLink }) => nativeLink ? [nativeLink] : []);
    const nativeCount = linkedEvents.length + preset.outsideSessions;
    for (let offset = 0; offset < nativeCount; offset += CENSUS_INGEST_BATCH_SIZE) {
      const batch = Array.from({ length: Math.min(CENSUS_INGEST_BATCH_SIZE, nativeCount - offset) }, (_, index) => {
        const linked = linkedEvents[offset + index];
        if (linked) return linked;
        const ordinal = offset + index - linkedEvents.length;
        const context = observationContext(ordinal, preset.outsideSessions);
        const nativeSessionKey = `usage-qa-outside-${Math.floor(ordinal / CENSUS_NATIVE_ROOTS) % preset.sessions}`;
        return buildObservation(context, { nativeSessionKey }, `usage-qa-native-observation-${ordinal}`);
      });
      const receipt = UsageNativeEventIngestBatchResponseSchema.parse(await request(USAGE_NATIVE_EVENT_INGEST_BATCH_PATH, 'POST', { events: batch }));
      if (receipt.failure || receipt.acknowledgedCount !== batch.length) {
        throw new Error(`Usage QA native import stopped at ${offset + receipt.acknowledgedCount} (${receipt.failure?.error ?? 'incomplete batch'})`);
      }
      eventCount += batch.length;
      tokens += batch.reduce((sum, event) => sum + (event.tokens.total ?? 0), 0);
    }
  }
  const quota = await seedUsageQaQuota({ request, material, nowMs, writePolicy, includeCensusAccount: census });
  return {
    auth, accountMode: account.mode, recoveryKey: formatRecoveryKey(auth.accountSigningSeed),
    quota, sampleSessionId: sampleSession.sessionId, sampleWorkDurationMs: sampleSession.duration,
    counts: { days: preset.days, sessions: preset.sessions, outsideSessions: preset.outsideSessions, events: eventCount, tokens },
  };
}

export async function writeUsageEvent(params: Readonly<{
  baseUrl: string;
  token: string;
  request: UsageEventIngestRequest;
}>): Promise<void> {
  const res = await fetchJson<{ success?: boolean }>(`${params.baseUrl}/v2/usage-events`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(params.request),
    timeoutMs: 15_000,
  });

  if (res.status !== 200 || res.data?.success !== true) {
    throw new Error(`Failed to seed usage event (status=${res.status})`);
  }
}

/** A direct Session grant allows the filter, while personal accounting stays with its Account. */
export async function assertSharedSessionUsage(params: Readonly<{
  baseUrl: string;
  sessionId: string;
  ownerToken: string;
  viewerToken: string;
  outsiderToken: string;
}>): Promise<void> {
  const { baseUrl, sessionId, ownerToken, viewerToken, outsiderToken } = params;
  const observedAt = Date.now();
  await writeUsageEvent({ baseUrl, token: ownerToken, request: {
    sessionId, observedAt, agentId: 'claude', source: 'claude_sdk', scope: 'turn_delta',
    externalKey: 'owner-private-accounting', isCumulative: false,
    tokens: { input: 24, output: 13, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 37 },
    cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD', costSource: 'none' },
  } });
  const currentHeaders = buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);
  const query = (token: string) => fetchJson<unknown>(`${baseUrl}/v2/usage/query`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...currentHeaders },
    body: JSON.stringify({ filters: { sessionIds: [sessionId] } }),
  });

  const owner = await query(ownerToken);
  assert.equal(owner.status, 200, 'The owner can read their usage in the shared Session');
  assert.equal(UsageAnalyticsQueryResponseSchema.parse(owner.data).totals.tokens.total, 37);

  const viewer = await query(viewerToken);
  assert.equal(viewer.status, 200, 'The viewer grant admits the Session filter');
  assert.equal(UsageAnalyticsQueryResponseSchema.parse(viewer.data).totals.eventCount, 0, 'The viewer cannot read the owner accounting');

  const outsider = await query(outsiderToken);
  assert.equal(outsider.status, 404, 'The outsider cannot use the Session filter');
  assert.deepEqual(outsider.data, { error: 'Session not found' });
}
