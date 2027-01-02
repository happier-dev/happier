import { requestSessionInputLiveWork } from '../../../../apps/cli/src/agent/runtime/session/input/sessionProviderInputAdmissionRpc';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { callSessionRpc } from '../../../../apps/cli/src/session/transport/rpc/sessionRpc';
import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { classifyActionCliResult } from '../../../../apps/cli/src/cli/actions/commandPresentation';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it, onTestFinished } from 'vitest';

import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import { presentUiProviderSpawnFailure } from '@happier-tests/ui-provider-failure-presentation';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ConnectedServiceCredentialHealthV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { QualifiedConnectedAccountCredentialMutationSuccessV4Schema, QualifiedConnectedAccountCredentialMutationV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountCredentialMutationV4';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { DEFAULT_SESSION_SPAWN_OPERATION_TIMEOUT_MS } from '@happier-dev/protocol/sessions/creation/sessionSpawnBudget';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { normalizeSpawnSessionErrorDetail } from '@happier-dev/protocol/sessions/spawnSession';
import {
  computeTeamCredentialSourceMemberKeyV1,
  TeamCredentialDirectMaterialPreparationResponseV1Schema,
  teamCredentialDirectMaterialPathV1,
} from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { TEAM_CREDENTIAL_SHARED_RECONNECT_CODE_V1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { TeamCredentialSourceCandidateListOutputV1Schema } from '@happier-dev/protocol/teams/credentials/sourceCandidatesV1';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoveryPageV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';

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

const physicalWriterCases = process.platform === 'linux'
  ? (['normal', 'forced', 'cleanup-refused'] as const).map(writerExit => ({
    agent: 'codex', mode: 'plain', sharing: 'friend', journey: 'refusal', writerExit, firstSender: 'owner',
  } as const))
  : [];

it.each([
  ...physicalWriterCases,
  { agent: 'claude', mode: 'e2ee', sharing: 'Team', journey: 'refusal', writerExit: undefined, firstSender: 'owner' },
  { agent: 'codex', mode: 'plain', sharing: 'friend', journey: 'refusal', writerExit: undefined, firstSender: 'owner' },
  { agent: 'claude', mode: 'plain', sharing: 'editor', journey: 'refusal', writerExit: undefined, firstSender: 'owner' },
  { agent: 'claude', mode: 'plain', sharing: 'editor', journey: 'refusal', writerExit: undefined, firstSender: 'editor' },
  { agent: 'claude', mode: 'plain', sharing: 'friend', journey: 'refusal', writerExit: undefined, firstSender: 'owner' },
  { agent: 'claude', mode: 'plain', sharing: 'friend', journey: 'withdrawal', writerExit: undefined, firstSender: 'owner' },
  { agent: 'codex', mode: 'plain', sharing: 'friend', journey: 'withdrawal', writerExit: undefined, firstSender: 'owner' },
] as const)('keeps the conversation through a $mode $sharing Direct $agent sign-in $journey ($firstSender first, writer exit: $writerExit)', async ({
  agent, mode, sharing, journey, writerExit, firstSender,
}) => {
  const testsStoppedStarts = agent === 'claude' && sharing === 'friend';
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const testDir = run.testDir(`${agent}-${sharing}-${journey}-${firstSender}${writerExit ? `-${writerExit}` : ''}`);
  const oldToken = `synthetic-old-${randomUUID()}`;
  const renewedToken = `synthetic-new-${randomUUID()}`;
  const queueRenewedToken = `synthetic-queue-renewed-${randomUUID()}`;
  let acceptedToken: string | null = oldToken;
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
    if (accessToken === acceptedToken) {
      response.writeHead(200).end();
      return;
    }
    response.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { code: 'token_invalidated' } }));
  });
  vendor.listen(0, '127.0.0.1');
  onTestFinished(() => new Promise<void>((resolve, reject) => vendor.close(error => error ? reject(error) : resolve())));
  await once(vendor, 'listening');
  const address = vendor.address();
  if (!address || typeof address === 'string') throw new Error('Missing vendor fixture address');
  const vendorUrl = `http://127.0.0.1:${address.port}/inference`;
  // Refuse the OS signal for just the fixture's detached writer child.
  const refusedSignalModule = writerExit === 'cleanup-refused' ? join(testDir, 'refuse-writer-child-signal.mjs') : null;
  if (refusedSignalModule) {
    await writeFile(refusedSignalModule, `
      import { appendFileSync, readFileSync } from 'node:fs';
      const registry = ${JSON.stringify(join(testDir, 'native.jsonl.writer'))};
      const kill = process.kill.bind(process);
      process.kill = (pid, signal) => {
        if (signal !== 0 && signal !== '0') {
          let writer;
          try { writer = JSON.parse(readFileSync(registry, 'utf8')); }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
          if (writer && Math.abs(pid) === writer.childPid) {
            let stat;
            try { stat = readFileSync('/proc/' + writer.childPid + '/stat', 'utf8'); }
            catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error; }
            if (stat && stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] === writer.childBirth) {
              appendFileSync(registry + '.refused', String(signal));
              throw Object.assign(new Error('Fixture refuses a signal to the detached writer child'), { code: 'EPERM' });
            }
          }
        }
        return kill(pid, signal);
      };
    `);
  }
  const vendorEnv = {
    HAPPIER_E2E_FAKE_CODEX_VENDOR_URL: vendorUrl,
    HAPPIER_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_OAUTH_TOKEN_URL: new URL('/oauth/token', vendorUrl).href,
    HAPPIER_CONNECTED_SERVICES_OPENAI_CODEX_OAUTH_TOKEN_URL: new URL('/oauth/token', vendorUrl).href,
    HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
    HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '0',
    NODE_OPTIONS: [withWorkspaceSourceRuntime(process.env).NODE_OPTIONS,
      ...(refusedSignalModule ? [`--import=${pathToFileURL(refusedSignalModule).href}`] : []),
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
    dir: testDir, requestLogPath: nativeLog, refusedAccessTokens: { vendorUrl, readNativeHome: true },
    persistThreadRollouts: true, distinctThreadStarts: true, writerExit,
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
  onTestFinished(async () => {
    try {
      await home.stop();
    } finally {
      if (writerExit) {
        const writer = await readFile(`${nativeLog}.writer`, 'utf8').then(JSON.parse, () => null) as {
          pid: number; birth: string; childPid: number; childBirth: string;
        } | null;
        if (writer) {
          for (const [pid, birth] of [[writer.pid, writer.birth], [writer.childPid, writer.childBirth]] as const) {
            const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
            if (stat && stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] === birth) {
              try { process.kill(pid, 'SIGKILL'); } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
              }
            }
          }
        }
      }
    }
  });
  const baseUrl = home.server.baseUrl;
  const owner = await home.createAccount('lender', mode === 'plain' ? { encryptionMode: 'plain' } : {});
  const member = await home.createAccount('recipient', mode === 'plain' ? { encryptionMode: 'plain' } : {});
  const [ownerId, memberId] = await Promise.all([owner, member].map(person => fetchAccountId(baseUrl, person.auth.token)));
  expect((await home.claimHomeOwner(owner)).result.status).toBe('claimed');
  let teamId: string | null = null;
  if (sharing === 'Team') {
    teamId = TeamCreationResultV1Schema.parse(await action(owner, 'teams.create', { v: 1, name: 'Direct renewal',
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
  const ownerMachine = await home.enrollDaemon(owner, { env: nativeEnv });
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
  const sources = async () => TeamCredentialSourceCandidateListOutputV1Schema.parse(await action(owner, 'teams.credentials.sources.list', { teamId }))
    .candidates.find(row => row.source.kind === 'connected_account' && row.source.target.account.accountId === ref.accountId);
  let candidate: Awaited<ReturnType<typeof sources>>;
  await waitFor(async () => {
    candidate = await sources();
    return candidate?.directExportSupport === 'supported';
  }, { intervalMs: 1_000, timeoutMs: 65_000, context: 'the lender publishes Direct support for the saved sign-in' });
  if (!candidate) throw new Error('The saved sign-in is missing from shareable sources');
  const resourceId = randomUUID();
  await action(owner, 'teams.credentials.create', { teamId, resourceId, displayName: 'Direct sign-in', source: candidate.source,
    deliveryPolicy: { preferredAllowedModes: ['direct'] }, sessionUsePolicy: 'personal_allowed',
    brokerPlacement: null, requestPolicy: null, allMembersAllowedRoutes: teamId ? ['direct'] : null, groupGrants: [], memberGrants: [],
    ...(teamId ? {} : { accountGrants: [{ accountId: memberId, allowedRoutes: ['direct'] }] }), usageLimits: [] });
  let shareState: unknown;
  let sharedResourceRevision: number | undefined;
  await waitFor(async () => {
    const result = await fetchJson(`${baseUrl}${TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1}`, { method: 'POST',
      headers: { Authorization: `Bearer ${member.credentials.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ teamIds: teamId ? [teamId] : [], ...(teamId ? {} : { includeAccountShares: true }),
        resourceIds: [resourceId], executionMachineId: machine.target.machineId }) });
    const page = TeamCredentialResourceDiscoveryPageV1Schema.parse(result.data);
    if (page.failures.length) throw new Error(JSON.stringify(page.failures));
    const resource = page.resources.find(row => row.id === resourceId);
    shareState = resource ? { readiness: resource.readiness, delivery: resource.directMaterialState, routes: resource.allowedRoutes } : page.resources.length;
    sharedResourceRevision = resource?.resourceRevision;
    return !!resource?.connectedServiceSelections.some(selection => selection.deliveryMode === 'direct');
  }, { intervalMs: 1_000, timeoutMs: 65_000, context: 'Home prepares the Direct grant' }).catch(error => { throw new Error(`${String(error)} ${JSON.stringify(shareState)}`); });
  const agentTarget = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agent] } as const;
  const modelSelection = { v: 2, updatedAt: Date.now(), ref: { source: 'native',
    agentTargetKey: buildBackendTargetKeyV2(agentTarget), modelId: agent === 'claude' ? 'claude-sonnet-4-6' : 'gpt-5.4' } } as const;
  if (sharedResourceRevision === undefined) throw new Error('The discovered Direct share has no revision');
  const connectedServices = { v: 2, bindingsByServiceId: { [buildQualifiedPluginContributionKey(service)]: {
    source: 'team_resource', resourceId, deliveryMode: 'direct', disclosedMember: ref,
  } } } as const;
  const start = async ({ selectModel = true, creationKey = randomUUID() } = {}) => joinSessionStart(member, machine.target.serverId, await member.executeAsPerson('session.spawn_new', {
    creationKey, executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
    agentTarget, ...(selectModel ? { modelSelection } : {}),
    terminal: { mode: 'plain' }, ...(teamId ? { primaryTeamId: teamId } : {}),
    ...(agent === 'codex' ? { teamCredentialBindings: [{
      v: 1, slot: { kind: 'connected_service_purpose', purpose: { consumer: agentTarget.identity, purpose: 'primary' } },
      resourceId, teamId, expectedResourceRevision: sharedResourceRevision, deliveryMode: 'direct',
    }] } : {}),
    connectedServices,
  }));

  const firstCreationKey = randomUUID();
  let started = await start({ creationKey: firstCreationKey });
  const isPendingBirth = (result: typeof started) => {
    const birth = result.ok ? SessionSpawnNewActionResultV1Schema.parse(result.result) : null;
    return birth?.type === 'pending' && birth.retryWithSameCreationKey === true;
  };
  if (isPendingBirth(started)) {
    await waitFor(async () => {
      started = await start({ creationKey: firstCreationKey });
      return !isPendingBirth(started);
    }, { timeoutMs: DEFAULT_SESSION_SPAWN_OPERATION_TIMEOUT_MS, failFast: true, context: 'the initial Session birth settles under its key' });
  }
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
  if (agent === 'codex') {
    // The creation receipt can arrive before the child registers its provider input RPC.
    await waitFor(async () => {
      if (!(await state()).active) return false;
      await runWithServerHttpBaseUrl(baseUrl, () => requestSessionInputLiveWork({
        callRpc: (method, request) => callSessionRpc({ token: member.credentials.token, sessionId, mode: 'plain', method, request }),
      }));
      return true;
    }, { intervalMs: 1_000, timeoutMs: DEFAULT_SESSION_SPAWN_OPERATION_TIMEOUT_MS, context: 'Codex can receive the first Send' });
  }
  await send('previous successful message');
  await waitForNative(async () => vendorCalls.length === 1 && (await nativeTurns()).length === 1 && (await state()).latestTurnStatus === 'completed',
    'old sign-in starts a conversation');
  const reconnect = CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired;
  const teamCredential = { v: 1, resourceId, reasonCode: reconnect };
  const setLenderHealth = async (credential: Awaited<ReturnType<typeof save>>, health: ConnectedServiceCredentialHealthV1) => {
    const result = await fetchJson(`${baseUrl}/v4/connect/qualified/credential/health`, {
      method: 'PATCH', headers: authHeaders,
      body: JSON.stringify({ ref, expectedCredentialRevision: credential.credentialRevision,
        expectedConfigurationRevision: credential.configurationRevision, health }),
    });
    expect(result.status, JSON.stringify(result.data)).toBe(200);
  };
  const openSelected = () => fetchJson<{ status?: unknown; reason?: unknown; error?: unknown }>(`${baseUrl}${teamCredentialDirectMaterialPathV1({ teamId, resourceId })}`, {
    method: 'POST', headers: { Authorization: `Bearer ${member.credentials.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ resourceId, slot: { kind: 'connected_service_purpose', purpose: { consumer: agentTarget.identity,
      purpose: agent === 'codex' ? 'primary' : 'model_upstream' } }, disclosedMember: ref, consumer: { kind: 'session', sessionId } }),
  });
  const sendWithCli = async (cli: Awaited<ReturnType<Person['actionsFromEnrolledCli']>>, message: string) => {
    const result = await cli.execute('session.message.send', { sessionId, message, reply: 'none' });
    if (!result.ok) {
      const detail = result.details && typeof result.details === 'object' ? Reflect.get(result.details, 'errorDetail') : undefined;
      return { detail: normalizeSpawnSessionErrorDetail(detail), message: result.error };
    }
    const payload = SessionMessageSendResultV1Schema.parse(result.result);
    const detail = 'errorDetail' in payload ? payload.errorDetail : 'startFailure' in payload ? payload.startFailure : undefined;
    const failure = await classifyActionCliResult('session.message.send', payload);
    const launch = normalizeSpawnSessionErrorDetail(detail);
    return { detail: launch, message: failure?.errorMessage ?? (launch?.kind === 'launch_error' ? launch.message : undefined) };
  };
  const readLenderPublication = async () => {
    const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1({
      kind: 'connected_account', service, connectedAccountId: ref.accountId,
    });
    const publication = await fetchJson(`${baseUrl}${teamCredentialDirectMaterialPathV1({ teamId, resourceId })}`
      + `?view=preparation&sourceMemberKey=${encodeURIComponent(sourceMemberKey)}`, { headers: authHeaders });
    expect(publication.status).toBe(200);
    return TeamCredentialDirectMaterialPreparationResponseV1Schema.parse(publication.data);
  };
  const assertBorrowerStartRefusals = async (cli: Awaited<ReturnType<Person['actionsFromEnrolledCli']>>) => {
    const resumed = await member.executeAsPerson('session.open', { sessionId, intent: 'resume' });
    expect.soft(resumed).toMatchObject({ ok: false, errorCode: TEAM_CREDENTIAL_SHARED_RECONNECT_CODE_V1,
      details: { errorDetail: { kind: 'launch_error', code: reconnect, teamCredential } } });
    const sent = await sendWithCli(cli, 'Stopped Send after the lender signs out');
    expect.soft(sent.detail).toMatchObject({ kind: 'launch_error', code: reconnect, teamCredential });
    expect.soft(sent.message).toEqual(expect.any(String));
    expect.soft(sent.message).not.toContain('PluginError(');
    const born = await start();
    const birthDetails = born.ok ? born.result : born.details;
    const birthFailure = SessionSpawnNewActionResultV1Schema.safeParse(birthDetails).data;
    const newRefusal = birthFailure?.type === 'error'
      ? birthFailure.code === 'session_team_credential_binding_rejected' ? birthFailure.reason
        : 'launchError' in birthFailure ? birthFailure.launchError?.teamCredential?.reasonCode : undefined
      : undefined;
    expect.soft(newRefusal ?? (!born.ok ? born.failureCause?.errorCode : undefined), JSON.stringify(born)).toBe(reconnect);
    const cliStart = await home.createSessionFromArgv(machine, [
      '--agent', agent, '--connected-services-json', JSON.stringify(connectedServices),
    ], 'new-session-after-lender-signs-out');
    expect.soft(cliStart).toMatchObject({ ok: false, error: {
      message: expect.stringMatching(/reconnect.*person who shared/is),
    } });
  };
  const assertLenderWithdrawalAndRecovery = async (currentCredential: Awaited<ReturnType<typeof save>>) => {
    const published = await readLenderPublication();
    expect(published.publishedSourceVersion).toEqual(expect.any(String));
    expect(published.recipients).toContainEqual(expect.objectContaining({ recipientAccountId: memberId, storedTupleCurrent: true }));
    const firstOpen = await openSelected();
    expect(firstOpen.status).toBe(200);
    expect(firstOpen.data).toMatchObject({ status: 'ready' });

    // Keep the lender running. Its Account change handler withdraws the published tuple.
    acceptedToken = null;
    await setLenderHealth(currentCredential, {
      v: 1, status: 'needs_reauth', reconnectRequired: true, providerErrorCode: 'invalid_grant',
    });
    await waitForNative(async () => {
      const current = await readLenderPublication();
      return current.publishedSourceVersion === null
        && current.recipients.some(recipient => recipient.recipientAccountId === memberId && recipient.expectedStoredSourceVersion === null);
    }, 'the lender daemon withdraws the signed-out publication');
    const withdrawn = await openSelected();
    expect.soft({ status: withdrawn.status, error: withdrawn.data?.error, reason: withdrawn.data?.reason })
      .toMatchObject({ status: 400, error: reconnect });

    const runningPrompt = 'Running Send after the lender withdraws the sign-in';
    const beforeRunning = await state();
    expect(beforeRunning.active).toBe(true);
    await send(runningPrompt);
    await waitForNative(async () => !!await readRefusedTurn(beforeRunning.lastRuntimeIssue?.occurredAt),
      'the running borrower receives a new refusal');
    const refused = await readRefusedTurn(beforeRunning.lastRuntimeIssue?.occurredAt);
    expect.soft(refused?.lastRuntimeIssue?.teamCredential).toEqual(teamCredential);

    await action(member, 'session.stop', { sessionId });
    await waitForNative(async () => !(await state()).active, 'borrower Session stops before the next start');
    const beforeStopped = [...vendorCalls];
    const nativeTurnsBeforeStopped = await nativeTurns();
    await assertBorrowerStartRefusals(await member.actionsFromEnrolledCli(machine));
    expect.soft(vendorCalls).toEqual(beforeStopped);
    expect.soft(await nativeTurns()).toEqual(nativeTurnsBeforeStopped);

    // Reconnect settles against the fresh revisions returned by the credential save.
    acceptedToken = queueRenewedToken;
    const reconnected = await save(queueRenewedToken, currentCredential);
    await setLenderHealth(reconnected, { v: 1, status: 'connected', reconnectRequired: false });
    await waitForNative(async () => {
      const reopened = await openSelected();
      return reopened.status === 200 && reopened.data?.status === 'ready';
    }, 'the lender republishes the reconnected sign-in');
    const beforeRecovery = await nativeTurns();
    expect(beforeRecovery[0]?.conversation).toEqual(expect.any(String));
    const recoveryPrompt = 'Next Send after the lender republishes the sign-in';
    await send(recoveryPrompt);
    await waitForNative(async () => (await nativeTurns()).length === beforeRecovery.length + 1
      && (await state()).latestTurnStatus === 'completed', 'the stopped borrower continues the same native conversation');
    expect((await nativeTurns()).at(-1)?.conversation).toBe(beforeRecovery[0]?.conversation);
    expect(vendorCalls).toEqual([...beforeStopped, 'queue-renewed']);
  };
  if (journey === 'withdrawal') {
    await assertLenderWithdrawalAndRecovery(first);
    return;
  }
  if (testsStoppedStarts) {
    await action(member, 'session.stop', { sessionId });
    await waitForNative(async () => !(await state()).active, 'borrower Session stops before the next start');
    const cli = await member.actionsFromEnrolledCli(machine);
    // Only the lender can republish Direct material. Keep the lender daemon down while opening the old publication.
    let currentCredential = first;
    await ownerMachine.restart(async () => {
      currentCredential = await save(`synthetic-rotated-${randomUUID()}`, currentCredential);
      const changed = await openSelected();
      expect(changed.status, JSON.stringify(changed.data)).toBe(200);
      expect(changed.data).toMatchObject({ status: 'unavailable', reason: 'source_changed' });
      const waiting = 'This shared sign-in is waiting for the computer of the person who shared it. Try again once that computer is online, or choose another account.';
      const appStart = await start({ selectModel: false });
      expect(appStart.ok).toBe(false);
      if (appStart.ok) throw new Error('The App started a Session during Direct material preparation');
      const appFailure = SessionSpawnNewActionResultV1Schema.parse(appStart.details);
      if (appFailure.type !== 'error') throw new Error('The App did not receive a spawn refusal');
      expect.soft(appFailure, JSON.stringify(appFailure)).toMatchObject({ launchError: { code: 'plugin_connected_account_direct_material_preparing' } });
      expect.soft(presentUiProviderSpawnFailure(appFailure).message).toBe(waiting);

      const cliStart = await home.createSessionFromArgv(machine, [
        '--agent', agent, '--connected-services-json', JSON.stringify(connectedServices),
      ], 'new-session-while-direct-source-changes');
      expect.soft(cliStart).toMatchObject({ ok: false, error: { message: waiting } });

      const staleSend = await sendWithCli(cli, 'Stopped Send while the source changes');
      expect.soft(staleSend.detail).toMatchObject({ kind: 'launch_error', code: 'plugin_connected_account_direct_material_source_changed' });
      expect.soft(staleSend.message).toEqual(expect.any(String));
      expect.soft(staleSend.message).not.toContain('PluginError(');

      await setLenderHealth(currentCredential, {
        v: 1, status: 'needs_reauth', reconnectRequired: true, providerErrorCode: 'invalid_grant',
      });

      await assertBorrowerStartRefusals(cli);
      expect.soft(await nativeTurns()).toHaveLength(1);
      expect.soft(vendorCalls).toEqual(['old']);
    });
    // Mirror verified reconnect settlement at the OAuth boundary. The V4 save preserves prior health.
    acceptedToken = renewedToken;
    const renewed = await save(renewedToken, currentCredential);
    await setLenderHealth(renewed, { v: 1, status: 'connected', reconnectRequired: false });
    let lastDirectOpen: { httpStatus: number; status?: unknown; reason?: unknown } | undefined;
    await waitForNative(async () => {
      const opened = await openSelected();
      const data = typeof opened.data === 'object' && opened.data !== null ? opened.data : {};
      lastDirectOpen = { httpStatus: opened.status, status: Reflect.get(data, 'status'),
        reason: Reflect.get(data, 'reason') ?? Reflect.get(data, 'error') };
      return lastDirectOpen.httpStatus === 200 && lastDirectOpen.status === 'ready';
    }, 'lender republishes the reconnected sign-in').catch((error: unknown) => {
      throw new Error(`${String(error)} ${JSON.stringify(lastDirectOpen)}`);
    });
    await send('Continue the same stopped conversation after the lender reconnects');
    await waitForNative(async () => vendorCalls.length === 2 && (await nativeTurns()).length === 2 && (await state()).latestTurnStatus === 'completed',
      'the stopped borrower continues with the reconnected sign-in');
    const [before, after] = await nativeTurns();
    expect(after?.conversation).toBe(before?.conversation);
    expect(vendorCalls).toEqual(['old', 'renewed']);
    return;
  }
  acceptedToken = renewedToken;
  await send('first message refused by the vendor');
  await waitForNative(async () => !!await readRefusedTurn(), 'first vendor refusal settles', 80_000);
  const refused = await readRefusedTurn();
  expect(refused?.lastRuntimeIssue?.source).toBe('auth_error');
  if (agent === 'codex') {
    expect(vendorPrompts).toContainEqual(expect.stringContaining('first message refused by the vendor'));
    expect(refused?.lastRuntimeIssue?.teamCredential).toEqual({
      v: 1, resourceId, reasonCode: 'connected_service_credential_reconnect_required',
    });
  }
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
  const previousPublication = editor ? (await readLenderPublication()).publishedSourceVersion : null;
  const renewed = await save(renewedToken, first);
  expect(renewed.credentialRevision).not.toBe(first.credentialRevision);
  expect(vendorCalls).toEqual(beforeReconnect);
  const waitForRenewedPublication = async (previous: Awaited<ReturnType<typeof readLenderPublication>>['publishedSourceVersion']) => {
    await waitForNative(async () => {
      const publication = await readLenderPublication();
      return publication.publishedSourceVersion !== null && publication.publishedSourceVersion !== previous
        && publication.recipients.some(recipient => recipient.recipientAccountId === memberId && recipient.storedTupleCurrent);
    }, 'Home publishes the renewed sign-in for the Session owner', 65_000);
  };
  const renewedMessage = 'next message after the lender reconnects';
  if (writerExit === 'cleanup-refused') {
    const localId = randomUUID();
    expect(await action(member, 'session.message.send', { sessionId, message: renewedMessage, localId, reply: 'none' }))
      .toMatchObject({ status: 'accepted', localId });
    const readPending = async () => {
      const result = await listPendingQueueV2({ baseUrl, token: member.credentials.token, sessionId });
      expect(result.status).toBe(200);
      return result.data.pending?.find(row => row.localId === localId);
    };
    await waitForNative(async () => (await state()).lastRuntimeIssue?.code === 'agent_resume_session_in_use',
      'the replacement reports the old writer', 85_000);
    const writer = JSON.parse(await readFile(`${nativeLog}.writer`, 'utf8'));
    const requests = await readFakeCodexAppServerRequestLog(nativeLog);
    expect(await readFile(`${nativeLog}.writer.refused`, 'utf8')).not.toBe('');
    expect(requests.filter(request => request.method === 'thread/start')).toHaveLength(1);
    expect(JSON.parse((await readFile(`${nativeLog}.opens`, 'utf8')).trim().split('\n')[0])).toMatchObject({
      threadId: writer.threadId, writerAlive: false, childAlive: true,
    });
    expect(await readPending()).toMatchObject({ localId, status: 'queued', content: { t: 'plain', v: expect.objectContaining({ content: expect.objectContaining({ text: renewedMessage }) }) } });
    expect(vendorCalls).toEqual(beforeReconnect);
    return;
  }
  if (editor && editorId) {
    const subject = { kind: 'account', accountId: editorId } as const;
    await action(member, 'session.access.grant.set', { sessionId, subject, accessLevel: 'view', canApprovePermissions: false });
    const input = { sessionId, message: renewedMessage, reply: 'none' };
    expect(await editor.executeAsPerson('session.message.send', input)).toMatchObject({
      ok: true, result: { status: 'rejected' },
    });
    expect(vendorCalls).toEqual(beforeReconnect);
    await action(member, 'session.access.grant.set', { sessionId, subject, accessLevel: 'edit', canApprovePermissions: false });
    await waitForRenewedPublication(previousPublication);
    if (firstSender === 'owner') await send(renewedMessage);
    else await action(editor, 'session.message.send', input);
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
  if (writerExit) {
    const first = JSON.parse(await readFile(`${nativeLog}.writer`, 'utf8')) as {
      threadId: string; pid: number; birth: string; childBirth: string;
    };
    expect(first.threadId).toBe(turns[0]?.conversation);
    expect(first.birth).toEqual(expect.any(String));
    expect(first.childBirth).toEqual(expect.any(String));
    const openings = (await readFile(`${nativeLog}.opens`, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(openings).toEqual([{ threadId: first.threadId, pid: expect.any(Number), writerAlive: false, childAlive: false }]);
    expect(openings[0].pid).not.toBe(first.pid);
    const signalAt = Number(await readFile(`${nativeLog}.term`, 'utf8'));
    expect(signalAt).toBeGreaterThan(0);
    if (writerExit === 'forced') {
      await expect(readFile(`${nativeLog}.exit`, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } else {
      expect(Number(await readFile(`${nativeLog}.exit`, 'utf8'))).toBeGreaterThanOrEqual(signalAt);
    }
    return;
  }
  if (agent === 'codex') {
    const personal = await joinSessionStart(owner, ownerMachine.target.serverId, await owner.executeAsPerson('session.spawn_new', {
      executionTarget: ownerMachine.target, directory: { kind: 'path', path: ownerMachine.workspaceDir },
      agentTarget, modelSelection, terminal: { mode: 'plain' },
      connectedServices: { v: 2, bindingsByServiceId: { [buildQualifiedPluginContributionKey(service)]: {
        source: 'connected', selection: 'profile', profileId: ref.accountId,
      } } },
    }));
    if (!personal.ok) throw new Error(`Personal Session spawn refused: ${personal.errorCode} ${personal.error}`);
    const personalSession = SessionSpawnNewActionResultV1Schema.parse(personal.result);
    if (personalSession.type !== 'success') throw new Error(`Personal Session did not open: ${JSON.stringify(personalSession)}`);
    const personalPrompt = 'refusal on the lender’s own account';
    acceptedToken = queueRenewedToken;
    await action(owner, 'session.message.send', { sessionId: personalSession.sessionId, message: personalPrompt, reply: 'none' });
    const readPersonalSession = () => fetchSessionV2(baseUrl, owner.credentials.token, personalSession.sessionId);
    await waitFor(async () => (await readPersonalSession()).latestTurnStatus === 'failed',
      { intervalMs: 1_000, timeoutMs: 80_000, context: 'the personal Codex sign-in refusal settles' });
    expect(vendorPrompts).toContainEqual(expect.stringContaining(personalPrompt));
    const ownIssue = (await readPersonalSession()).lastRuntimeIssue;
    expect(ownIssue?.source).toBe('auth_error');
    expect(ownIssue?.teamCredential).toBeUndefined();
  }
  if (agent === 'claude') {
    expect(turns[1]?.call).toBe(turns[0]?.call);
    expect(turns[2]?.call).not.toBe(turns[1]?.call);
    expect(turns[3]?.call).not.toBe(turns[2]?.call);
    const waiting = (editor ? ['waiting maple', 'waiting oak'] : ['waiting maple', 'waiting oak', 'waiting cedar'])
      .map(message => ({ localId: randomUUID(), message }));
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
      // Each Action must finish before the next Account signs in to the same App process.
      for (const [index, input] of waiting.entries()) {
        const person = (index === (firstSender === 'editor' ? 0 : 1) && editor) || member;
        expect(await action(person, 'session.message.send', {
          sessionId, ...input, requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none',
        })).toMatchObject({ status: 'accepted', localId: input.localId });
      }
      expect(await pending()).toEqual(waiting.map(({ localId }) => expect.objectContaining({ localId, status: 'queued' })));
      expect(vendorCalls.slice(vendorCallsBeforeQueue)).toEqual(['renewed']);
      const previousPublication = editor ? (await readLenderPublication()).publishedSourceVersion : null;
      const queueRenewal = await save(queueRenewedToken, renewed);
      expect(queueRenewal.credentialRevision).not.toBe(renewed.credentialRevision);
      if (editor) await waitForRenewedPublication(previousPublication);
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
      [heldPrompt, ...waiting.map(input => input.message)].map(message => expect.stringContaining(message)),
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
