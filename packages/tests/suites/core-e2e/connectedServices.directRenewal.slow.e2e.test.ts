import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { QualifiedConnectedAccountCredentialMutationSuccessV4Schema, QualifiedConnectedAccountCredentialMutationV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountCredentialMutationV4';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamCredentialSourceCandidateListOutputV1Schema } from '@happier-dev/protocol/teams/credentials/sourceCandidatesV1';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoveryPageV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';

import { readEncryptedAccountWritePolicy, upsertEncryptedAccountSettingsV2, upsertPlainAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { CLAUDE_CODE_E2E_OAUTH_SCOPE, resolveQualifiedConnectedAccountServiceForLegacyServiceId } from '../../src/testkit/connectedServicesRecovery';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, fakeClaudeFixturePath, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { fetchJson } from '../../src/testkit/http';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { createRunDirs } from '../../src/testkit/runDir';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'direct-sign-in-renewal' });
type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;

async function action(person: Person, id: ActionId, input: unknown) {
  const result = await person.executeAsPerson(id, input, { presentUserConfirmation: { actionId: id } });
  if (!result.ok) throw new Error(`${id} refused: ${result.errorCode} ${result.error}`);
  return result.result;
}

it.each([
  { agent: 'claude', mode: 'e2ee', sharing: 'Team' },
  { agent: 'codex', mode: 'plain', sharing: 'friend' },
  { agent: 'claude', mode: 'plain', sharing: 'editor' },
] as const)('keeps the conversation when the next Send renews a refused $mode $sharing Direct $agent sign-in', async ({ agent, mode, sharing }) => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const testDir = run.testDir(`${agent}-${sharing}`);
  const oldToken = `synthetic-old-${randomUUID()}`;
  const renewedToken = `synthetic-new-${randomUUID()}`;
  const queueRenewedToken = `synthetic-queue-renewed-${randomUUID()}`;
  let acceptedToken = oldToken;
  const signIns = new Map([[oldToken, 'old'], [renewedToken, 'renewed'], [queueRenewedToken, 'queue-renewed']]);
  const vendorCalls: string[] = [];
  const vendorPrompts: string[] = [];
  const heldPrompt = 'refusal with waiting messages';
  const releaseRefusal = Promise.withResolvers<void>();
  const vendor = createServer(async (request, response) => {
    if (request.url === '/api/oauth/profile' || request.url === '/vendor/api.anthropic.com/api/oauth/profile') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        account: { uuid: 'vendor-subject', email_address: 'direct-lender@example.test', has_claude_max: true },
        organization: { uuid: 'direct-claude-org', organization_type: 'claude_max', rate_limit_tier: 'default_claude_max_20x' },
      }));
      return;
    }
    if (request.url !== '/inference') {
      response.writeHead(request.url === '/oauth/token' ? 400 : 503, { 'Content-Type': 'application/json' })
        .end(JSON.stringify(request.url === '/oauth/token' ? { error: 'invalid_grant' } : {}));
      return;
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    const { accessToken, userText } = JSON.parse(body);
    vendorCalls.push(signIns.get(accessToken) ?? 'unknown');
    if (typeof userText === 'string') vendorPrompts.push(userText);
    if (typeof userText === 'string' && userText.includes(heldPrompt)) await releaseRefusal.promise;
    response.writeHead(accessToken === acceptedToken ? 200 : 401).end();
  });
  vendor.listen(0, '127.0.0.1');
  onTestFinished(() => new Promise<void>((resolve, reject) => vendor.close(error => error ? reject(error) : resolve())));
  await once(vendor, 'listening');
  const address = vendor.address();
  if (!address || typeof address === 'string') throw new Error('Missing vendor fixture address');
  const vendorUrl = `http://127.0.0.1:${address.port}/inference`;
  const vendorEnv = {
    HAPPIER_E2E_FAKE_CODEX_VENDOR_URL: vendorUrl,
    HAPPIER_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_OAUTH_TOKEN_URL: new URL('/oauth/token', vendorUrl).href,
    HAPPIER_CONNECTED_SERVICES_OPENAI_CODEX_OAUTH_TOKEN_URL: new URL('/oauth/token', vendorUrl).href,
    HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
    HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '0',
    NODE_OPTIONS: [withWorkspaceSourceRuntime(process.env).NODE_OPTIONS,
      `--import=${new URL('../../src/fixtures/fake-codex-vendor-api.mjs', import.meta.url).href}`,
      ...(agent === 'claude' ? [`--import=${new URL('../../src/fixtures/fake-claude-oauth-profile.mjs', import.meta.url).href}`] : []),
    ].join(' '),
  };
  const editorWorkspace = sharing === 'editor' ? await mkdtemp(join(tmpdir(), 'happier-direct-renewal-')) : undefined;
  if (editorWorkspace) onTestFinished(() => rm(editorWorkspace, { recursive: true, force: true }));
  const editorClaude = editorWorkspace ? await createIsolatedFakeClaudeControlShim({
    testDir: editorWorkspace, captureEnvironmentKeys: [], logFullStdin: false, keepLaunchConfigDir: true,
    scenario: 'auth-refused-while-stale-token', nativeOAuthInferenceUrl: vendorUrl,
  }) : undefined;
  const nativeLog = editorClaude?.logPath ?? join(testDir, 'native.jsonl');
  const executable = agent === 'claude' ? editorClaude?.executablePath ?? fakeClaudeFixturePath() : await writeFakeCodexAppServerScript({
    dir: testDir, requestLogPath: nativeLog, refusedAccessTokens: { vendorUrl, readNativeHome: true }, persistThreadRollouts: true, distinctThreadStarts: true,
  });
  const nativeEnv = agent === 'claude' ? {
    HAPPIER_CLAUDE_PATH: executable, HAPPIER_E2E_FAKE_CLAUDE_LOG: nativeLog,
    HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: 'auth-refused-while-stale-token',
    HAPPIER_E2E_FAKE_CLAUDE_INFERENCE_URL: vendorUrl, HAPPIER_E2E_FAKE_CLAUDE_REQUIRE_NATIVE_OAUTH: '1',
  } : {
    HAPPIER_CODEX_PATH: executable, HAPPIER_CODEX_APP_SERVER_BIN: executable, HAPPIER_CODEX_BACKEND_MODE: 'appServer',
  };
  const home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    daemonAuthentication: mode === 'plain' ? 'existing-terminal' : undefined,
    daemonEnv: vendorEnv,
    serverEnv: {
      HAPPIER_API_RATE_LIMITS_ENABLED: '0', HAPPIER_FEATURE_AGENTS_CLAUDE_UNIFIED_TERMINAL__ENABLED: '0',
      HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
      HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1', HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
      ...(mode === 'plain' ? { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } : {}),
    },
  });
  onTestFinished(() => home.stop());
  const baseUrl = home.server.baseUrl;
  const owner = await home.createAccount('lender', mode === 'plain' ? { encryptionMode: 'plain' } : {});
  const member = await home.createAccount('recipient', mode === 'plain' ? { encryptionMode: 'plain' } : {});
  const [ownerId, memberId] = await Promise.all([owner, member].map(person => fetchAccountId(baseUrl, person.auth.token)));
  expect((await home.claimHomeOwner(owner)).result.status).toBe('claimed');
  let teamId: string | null = null;
  if (sharing === 'Team') {
    teamId = TeamSummaryV1Schema.parse(await action(owner, 'teams.create', { v: 1, name: 'Direct renewal',
      initialOwnerAccountId: ownerId, requestKey: randomUUID() })).id;
    await action(owner, 'teams.members.add', { v: 1, teamId, accountId: memberId, role: 'member', historyAccess: 'all_existing' });
  } else {
    await setUsername(baseUrl, owner.auth.token, 'direct_lender');
    await setUsername(baseUrl, member.auth.token, 'direct_recipient');
    await addFriend(baseUrl, owner.auth.token, memberId);
    await addFriend(baseUrl, member.auth.token, ownerId);
  }
  if (agent === 'claude') {
    const settings = { claudeUnifiedTerminalEnabled: false, claudeRemoteAgentSdkEnabled: true };
    if (mode === 'plain') {
      await upsertPlainAccountSettingsV2({ baseUrl, token: member.credentials.token, settings });
    } else {
      const memberCrypto = resolveCliAccountScopedCryptoMaterial(member.credentials);
      if (!memberCrypto) throw new Error('Encrypted recipient missing its content key');
      await upsertEncryptedAccountSettingsV2({ baseUrl, token: member.credentials.token, material: memberCrypto,
        writePolicy: await readEncryptedAccountWritePolicy({ baseUrl, token: member.credentials.token }), settings });
    }
  }
  await home.enrollDaemon(owner, { env: nativeEnv });
  const editor = sharing === 'editor' ? await home.createAccount('editor', { encryptionMode: 'plain' }) : null;
  const computerOwner = editor ? await home.createAccount('computer-owner', { encryptionMode: 'plain' }) : member;
  const editorId = editor ? await fetchAccountId(baseUrl, editor.auth.token) : null;
  const machine = await home.enrollDaemon(computerOwner, { env: nativeEnv, workspaceDir: editorWorkspace });
  if (editor && editorId) {
    const computerOwnerId = await fetchAccountId(baseUrl, computerOwner.auth.token);
    expect(new Set([ownerId, memberId, editorId, computerOwnerId]).size).toBe(4);
    await setUsername(baseUrl, computerOwner.auth.token, 'direct_computer_owner');
    await setUsername(baseUrl, editor.auth.token, 'direct_editor');
    await addFriend(baseUrl, member.auth.token, computerOwnerId);
    await addFriend(baseUrl, computerOwner.auth.token, memberId);
    await addFriend(baseUrl, member.auth.token, editorId);
    await addFriend(baseUrl, editor.auth.token, memberId);
    expect(await action(computerOwner, 'machines.access.grant.set', {
      ...machine.target, level: 'view', accessClass: 'full', principal: { kind: 'account', accountId: memberId },
    })).toMatchObject({ kind: 'saved' });
    expect(await action(computerOwner, 'machines.access.prepareKeys', machine.target)).toMatchObject({ kind: 'prepared' });
  }
  const service = resolveQualifiedConnectedAccountServiceForLegacyServiceId(agent === 'claude' ? 'claude-subscription' : 'openai-codex');
  const ref = { service, accountId: randomUUID() };
  const metadata = { displayName: 'Synthetic shared sign-in', providerIdentity: { accountId: 'vendor-subject', email: 'direct-lender@example.test',
    ...(agent === 'claude' ? { organizationId: 'direct-claude-org' } : {}) },
    ...(agent === 'claude' ? { scopes: CLAUDE_CODE_E2E_OAUTH_SCOPE.split(' ') } : {}) };
  const authHeaders = { Authorization: `Bearer ${owner.credentials.token}`, 'Content-Type': 'application/json' };
  const save = async (accessToken: string, previous?: ReturnType<typeof QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse>) => {
    const payload = projectQualifiedConnectedAccountCredentialPlaintextV1({ ref, authenticationModeId: 'oauth', metadata, now: Date.now(),
      payload: { v: 1, values: { accessToken, refreshToken: `synthetic-refresh-${randomUUID()}`,
        providerAccountId: 'vendor-subject', providerEmail: 'direct-lender@example.test', tokenType: 'Bearer', expiresAtMs: String(Date.now() + 3_600_000),
        ...(agent === 'claude' ? { scopes: CLAUDE_CODE_E2E_OAUTH_SCOPE, organizationUuid: 'direct-claude-org' } : {}) } } });
    const cryptoMaterial = resolveCliAccountScopedCryptoMaterial(owner.credentials);
    if (mode === 'e2ee' && !cryptoMaterial) throw new Error('Encrypted lender missing its content key');
    const content = mode === 'plain' || !cryptoMaterial
      ? sealQualifiedConnectedAccountContentEnvelope({ accountMode: 'plain', kind: 'credential', payload, randomBytes })
      : sealQualifiedConnectedAccountContentEnvelope({ accountMode: 'e2ee', kind: 'credential', payload, randomBytes,
        material: cryptoMaterial, writePolicy: await readEncryptedAccountWritePolicy({ baseUrl, token: owner.credentials.token }) });
    const result = await fetchJson(`${baseUrl}/v4/connect/qualified/credential`, { method: 'POST', headers: authHeaders,
      body: JSON.stringify(QualifiedConnectedAccountCredentialMutationV4Schema.parse({ ref, authenticationModeId: 'oauth', content, metadata,
        expectedCredentialRevision: previous?.credentialRevision ?? null,
        ...(previous ? { expectedConfigurationRevision: previous.configurationRevision, reconnect: {} } : {}) })) });
    expect(result.status, JSON.stringify(result.data)).toBe(200);
    return QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(result.data);
  };
  const first = await save(oldToken);
  const candidate = TeamCredentialSourceCandidateListOutputV1Schema.parse(await action(owner, 'teams.credentials.sources.list', { teamId }))
    .candidates.find(row => row.source.kind === 'connected_account' && row.source.target.account.accountId === ref.accountId);
  if (!candidate) throw new Error('The saved sign-in is missing from shareable sources');
  const resourceId = randomUUID();
  await action(owner, 'teams.credentials.create', { teamId, resourceId, displayName: 'Direct sign-in', source: candidate.source,
    deliveryPolicy: { preferredAllowedModes: ['direct'] }, sessionUsePolicy: 'personal_allowed',
    brokerPlacement: null, requestPolicy: null, allMembersAllowedRoutes: teamId ? ['direct'] : null, groupGrants: [], memberGrants: [],
    ...(teamId ? {} : { accountGrants: [{ accountId: memberId, allowedRoutes: ['direct'] }] }), usageLimits: [] });
  let shareState: unknown;
  await waitFor(async () => {
    const result = await fetchJson(`${baseUrl}${TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1}`, { method: 'POST',
      headers: { Authorization: `Bearer ${member.credentials.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ teamIds: teamId ? [teamId] : [], ...(teamId ? {} : { includeAccountShares: true }),
        resourceIds: [resourceId], executionMachineId: machine.target.machineId }) });
    const page = TeamCredentialResourceDiscoveryPageV1Schema.parse(result.data);
    if (page.failures.length) throw new Error(JSON.stringify(page.failures));
    const resource = page.resources.find(row => row.id === resourceId);
    shareState = resource ? { readiness: resource.readiness, delivery: resource.directMaterialState, routes: resource.allowedRoutes } : page.resources.length;
    return !!resource?.connectedServiceSelections.some(selection => selection.deliveryMode === 'direct');
  }, { intervalMs: 1_000, timeoutMs: 65_000, context: 'Home prepares the Direct grant' }).catch(error => { throw new Error(`${String(error)} ${JSON.stringify(shareState)}`); });
  const agentTarget = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agent] } as const;
  const started = await joinSessionStart(member, machine.target.serverId, await member.executeAsPerson('session.spawn_new', {
    executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
    agentTarget, modelSelection: { v: 2, updatedAt: Date.now(), ref: { source: 'native',
      agentTargetKey: buildBackendTargetKeyV2(agentTarget), modelId: agent === 'claude' ? 'claude-sonnet-4-6' : 'gpt-5.4' } },
    terminal: { mode: 'plain' }, ...(teamId ? { primaryTeamId: teamId } : {}),
    connectedServices: { v: 2, bindingsByServiceId: { [buildQualifiedPluginContributionKey(service)]: {
      source: 'team_resource', resourceId, deliveryMode: 'direct', disclosedMember: ref,
    } } },
  }));
  if (!started.ok) throw new Error(`Session spawn refused: ${started.errorCode} ${started.error}`);
  const session = SessionSpawnNewActionResultV1Schema.parse(started.result);
  if (session.type !== 'success') throw new Error(`Session did not open: ${JSON.stringify(session)}`);
  const { sessionId } = session;
  const send = async (message: string) => {
    await action(member, 'session.message.send', { sessionId, message, reply: 'none' });
  };
  const nativeTurns = async () => agent === 'claude'
    ? (await readFakeClaudeLogEvents(nativeLog)).filter(event => event.type === 'sdk_auth_accepted' || event.type === 'sdk_auth_refused')
      .map(event => ({ conversation: event.sessionId, call: event.invocationId }))
    : (await readFakeCodexAppServerRequestLog(nativeLog)).filter(event => event.method === 'turn/start')
      .map(event => ({ conversation: (event.params as { threadId: string }).threadId, call: null }));
  const state = () => fetchSessionV2(baseUrl, member.credentials.token, sessionId);
  const readRefusedTurn = async (earlierIssueAt?: number) => {
    const row = await state();
    return row.latestTurnStatus === 'failed' && row.lastRuntimeIssue && row.lastRuntimeIssue.occurredAt !== earlierIssueAt ? row : null;
  };
  const waitForNative = async (condition: () => boolean | Promise<boolean>, context: string, timeoutMs = 55_000) => {
    await waitFor(condition, { intervalMs: 1_000, timeoutMs, context }).catch(async error => {
      const row = await state();
      throw new Error(`${String(error)} ${JSON.stringify({ vendorCalls, nativeTurns: await nativeTurns(),
        status: row.latestTurnStatus, issue: row.lastRuntimeIssue?.code, pending: row.pendingCount })}`);
    });
  };
  await send('previous successful message');
  await waitForNative(async () => vendorCalls.length === 1 && (await nativeTurns()).length === 1 && (await state()).latestTurnStatus === 'completed',
    'old sign-in starts a conversation');
  acceptedToken = renewedToken;
  await send('first message refused by the vendor');
  await waitForNative(async () => !!await readRefusedTurn(), 'first vendor refusal settles', 80_000);
  const refused = await readRefusedTurn();
  expect(refused?.lastRuntimeIssue?.source).toBe('auth_error');
  expect((await nativeTurns()).length).toBe(2);
  if (agent === 'claude') {
    await send('next message before the lender reconnects');
    await waitForNative(async () => !!await readRefusedTurn(refused?.lastRuntimeIssue?.occurredAt), 'one more clear refusal', 110_000);
    expect((await readRefusedTurn(refused?.lastRuntimeIssue?.occurredAt))?.lastRuntimeIssue?.failureCause?.failureReason)
      .toBe(refused?.lastRuntimeIssue?.failureCause?.failureReason);
    expect(vendorCalls).toEqual(['old', 'old', 'old']);
  }
  const beforeReconnect = [...vendorCalls];
  const beforeSend = await nativeTurns();
  const renewed = await save(renewedToken, first);
  expect(renewed.credentialRevision).not.toBe(first.credentialRevision);
  expect(vendorCalls).toEqual(beforeReconnect);
  const renewedMessage = 'next message after the lender reconnects';
  if (editor && editorId) {
    const subject = { kind: 'account', accountId: editorId } as const;
    await action(member, 'session.access.grant.set', { sessionId, subject, accessLevel: 'view', canApprovePermissions: false });
    const input = { sessionId, message: renewedMessage, reply: 'none' };
    expect(await editor.executeAsPerson('session.message.send', input)).toMatchObject({
      ok: true, result: { status: 'rejected' },
    });
    expect(vendorCalls).toEqual(beforeReconnect);
    await action(member, 'session.access.grant.set', { sessionId, subject, accessLevel: 'edit', canApprovePermissions: false });
    await action(editor, 'session.message.send', input);
  } else {
    await send(renewedMessage);
  }
  await waitForNative(() => vendorCalls.length > beforeReconnect.length, 'the next Send reaches the vendor', 110_000);
  expect(vendorCalls).toEqual([...beforeReconnect, 'renewed']);
  await waitFor(async () => (await nativeTurns()).length === beforeSend.length + 1,
    { intervalMs: 1_000, timeoutMs: 40_000, context: 'one delivery on the same native conversation' });
  const turns = await nativeTurns();
  await waitFor(async () => (await state()).latestTurnStatus === 'completed',
    { intervalMs: 1_000, timeoutMs: 35_000, context: 'the renewed turn finishes' });
  expect(turns.every(turn => turn.conversation && turn.conversation === turns[0]?.conversation)).toBe(true);
  expect(vendorPrompts.filter(prompt => prompt.includes(renewedMessage))).toHaveLength(1);
  expect(vendorCalls).toEqual([...beforeReconnect, 'renewed']);
  if (agent === 'claude') {
    expect(turns[1]?.call).toBe(turns[0]?.call);
    expect(turns[2]?.call).not.toBe(turns[1]?.call);
    expect(turns[3]?.call).not.toBe(turns[2]?.call);
    const waiting = (editor ? ['waiting maple', 'waiting oak'] : ['waiting maple', 'waiting oak', 'waiting cedar'])
      .map(message => ({ localId: randomUUID(), message }));
    let deliveryOrder = waiting;
    const waitingIds = waiting.map(({ localId }) => localId);
    const pending = async () => {
      const result = await listPendingQueueV2({ baseUrl, token: member.credentials.token, sessionId });
      expect(result.status).toBe(200);
      return result.data.pending;
    };
    const nativeLaunches = async () => (await readFakeClaudeLogEvents(nativeLog))
      .filter(event => event.type === 'invocation' && event.mode === 'sdk').map(event => event.invocationId);
    const launchesBeforeQueue = await nativeLaunches();
    const vendorCallsBeforeQueue = vendorCalls.length;
    const vendorPromptsBeforeQueue = vendorPrompts.length;
    acceptedToken = queueRenewedToken;
    try {
      await send(heldPrompt);
      await waitForNative(() => vendorPrompts.slice(vendorPromptsBeforeQueue).some(prompt => prompt.includes(heldPrompt)),
        'the provider reaches the held refusal');
      const enqueue = async (person: Person, input: typeof waiting[number]) => {
        expect(await action(person, 'session.message.send', {
          sessionId, ...input, requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none',
        })).toMatchObject({ status: 'accepted', localId: input.localId });
      };
      if (editor) {
        await Promise.all(waiting.map((input, index) => enqueue(index === 0 ? member : editor, input)));
        const queuedIds = (await pending() ?? []).map(({ localId }) => localId);
        expect(queuedIds.toSorted()).toEqual(waitingIds.toSorted());
        deliveryOrder = waiting.toSorted((left, right) => queuedIds.indexOf(left.localId) - queuedIds.indexOf(right.localId));
      } else {
        for (const input of waiting) await enqueue(member, input);
      }
      expect(await pending()).toEqual(deliveryOrder.map(({ localId }) => expect.objectContaining({ localId, status: 'queued' })));
      expect(vendorCalls.slice(vendorCallsBeforeQueue)).toEqual(['renewed']);
      const queueRenewal = await save(queueRenewedToken, renewed);
      expect(queueRenewal.credentialRevision).not.toBe(renewed.credentialRevision);
    } finally {
      releaseRefusal.resolve();
    }

    await waitForNative(async () => {
      const observed = await nativeTurns();
      const row = await state();
      return observed.length >= turns.length + waiting.length + 1
        && row.latestTurnStatus === 'completed' && (await pending())?.length === 0;
    }, 'the messages already waiting complete after the refusal', 110_000);
    const [rejected, ...delivered] = (await nativeTurns()).slice(turns.length);
    expect(vendorPrompts.slice(vendorPromptsBeforeQueue)).toEqual(
      [heldPrompt, ...deliveryOrder.map(input => input.message)].map(message => expect.stringContaining(message)),
    );
    expect(vendorCalls.slice(vendorCallsBeforeQueue)).toEqual(['renewed', ...waiting.map(() => 'queue-renewed')]);
    expect(rejected).toEqual(turns.at(-1));
    expect(delivered).toEqual(waiting.map(() => ({
      conversation: rejected?.conversation, call: delivered[0]?.call,
    })));
    expect(delivered[0]?.call).not.toBe(rejected?.call);
    expect((await nativeLaunches()).slice(launchesBeforeQueue.length)).toEqual([delivered[0]?.call]);
  }
}, 720_000);
