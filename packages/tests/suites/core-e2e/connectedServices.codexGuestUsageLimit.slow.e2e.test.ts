import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it, onTestFinished } from 'vitest';
import { installBundledPluginUiDeclarationsForTests, installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import { SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { isPendingUsageLimitRecoveryStatus, readSessionUsageLimitWaitFromMetadata, SESSION_USAGE_LIMIT_WAITS_PATH_V1, SessionUsageLimitWaitPageV1Schema } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';

import { projectBundledPluginUiDeclaration } from '../../../../apps/cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';
import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { captureActiveServerAccountScopeLifetime } from '../../../../apps/ui/sources/sync/domains/scope/activeServerAccountScope';
import { SESSION_OWNER_METADATA_PROJECTION } from '../../../../apps/ui/sources/sync/domains/session/readSessionOwnerMetadataView';
import { selectHomeQualifiedSession } from '../../../../apps/ui/sources/sync/domains/session/selectHomeQualifiedSession';
import { storage } from '../../../../apps/ui/sources/sync/domains/state/storage';
import { preparePickedSessionConnectedAccount } from '../../../../apps/ui/sources/sync/ops/connectedAccounts/renewLentConnectedAccounts';
import { settleGuestSessionConnectedServiceAuthSwitch } from '../../../../apps/ui/sources/sync/ops/connectedServices/sessionAuthSwitch';
import { getSyncSingleton } from '../../../../apps/ui/sources/sync/runtime/getSyncSingleton';
import { readIndexedBundledDeclarationManifest } from '../../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { upsertEncryptedAccountSettingsV2, upsertPlainAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { startFakeTokenServer } from '../../src/testkit/connectedServicesCodexDaemon';
import { createConnectedServiceProfile, readRuntimeAuthRecoveryIntent, resolveQualifiedConnectedAccountServiceForLegacyServiceId } from '../../src/testkit/connectedServicesRecovery';
import { DAEMON_LOG_SUFFIX } from '../../../../apps/cli/src/utils/logs/logRetention';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { sendUserMessage } from '../../src/testkit/sessionUserMessage';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { waitForApi } from '../../src/testkit/timing';

type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;

async function accept(person: Person, action: Parameters<Person['executeAsPerson']>[0], input: unknown) {
  const answer = await person.executeAsPerson(action, input);
  if (!answer.ok) throw new Error(`${action} refused: ${JSON.stringify(answer)}`);
  return answer.result;
}

it.each([
  { name: 'encrypted guest on a Full machine at reset', encryption: 'e2ee', accessClass: 'full', action: 'reset' },
  { name: 'encrypted guest on a Restricted machine presses Check limit now after restart', encryption: 'e2ee', accessClass: 'restricted', action: 'restart-and-check' },
  { name: 'plain guest on a Full machine presses Check limit now', encryption: 'plain', accessClass: 'full', action: 'check' },
  { name: 'plain guest on a Full machine at reset', encryption: 'plain', accessClass: 'full', action: 'reset' },
  { name: 'encrypted guest switches A to B and continues on B at reset', encryption: 'e2ee', accessClass: 'full', action: 'reset', change: 'before-limit' },
  { name: 'encrypted guest switches A to B and checks B after restart', encryption: 'e2ee', accessClass: 'restricted', action: 'restart-and-check', change: 'before-limit' },
  { name: 'encrypted guest switches A to B while waiting on A', encryption: 'e2ee', accessClass: 'full', action: 'reset', change: 'while-waiting' },
  { name: 'encrypted guest presses Stop while waiting', encryption: 'e2ee', accessClass: 'full', action: 'stop' },
  { name: 'encrypted guest after Cancel sends queued messages in order', encryption: 'e2ee', accessClass: 'full', action: 'cancel' },
  { name: 'encrypted guest on Automatic continues with the same loan', encryption: 'e2ee', accessClass: 'full', action: 'check', change: 'automatic' },
  { name: 'guest and computer owner with the same profile have separate native homes', encryption: 'e2ee', accessClass: 'full', action: 'reset', change: 'before-limit', sharedProfileId: true },
  ...(['plain', 'e2ee'] as const).flatMap(encryption => (['app', 'cli'] as const).map(surface => ({
    name: `later ${encryption} guest ${surface} message waits with its current explicit choice`,
    encryption, accessClass: 'full', action: 'check', laterChoice: surface,
  } as const))),
  ...(['plain', 'e2ee'] as const).flatMap(encryption => (['app', 'cli'] as const).map(surface => ({
    name: `shared ${encryption} Session with later ${surface} Sends`,
    encryption, accessClass: 'full', action: 'check', laterChoice: surface, sharedSession: true,
  } as const))),
] as const)('settles the connected-account usage-limit wait for $name', async scenario => {
  const { encryption, accessClass, action } = scenario;
  const change = 'change' in scenario ? scenario.change : undefined;
  const sharedProfileId = 'sharedProfileId' in scenario;
  const laterChoice = 'laterChoice' in scenario ? scenario.laterChoice : undefined;
  const sharedSession = 'sharedSession' in scenario;
  const checksEarly = action === 'check' || action === 'restart-and-check';
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
    join(repoRootDir(), 'apps/cli/assets/bundled-plugin-manifests/codex.json')));
  onTestFinished(installBundledPluginUiDeclarationsForTests([await projectBundledPluginUiDeclaration({
    packageName: '@happier-dev/plugins-codex', packageVersion: manifest.version, manifest, artifactGraphs: [],
  })]));

  const profileId = 'guest-chatgpt';
  const replacementProfileId = 'guest-other-chatgpt';
  const limitProfileId = change === 'before-limit' ? replacementProfileId : profileId;
  const accessToken = `access-${profileId}`;
  const replacementToken = `access-${replacementProfileId}`;
  const limitToken = `access-${limitProfileId}`;
  const interrupted = 'Finish the interrupted message.';
  const ownerInterrupted = 'The owner asks at the account limit.';
  const ownerToken = 'access-owner-chatgpt';
  type VendorTurn = { accessToken: string | null; prompt: string; threadId: string; nativeHome: string; pid: number };
  const requests: VendorTurn[] = [];
  const ownerTurns: VendorTurn[] = [];
  let resetsAtMs = 0;
  let released = false;
  const vendor = await startFakeTokenServer({ respond: ({ path, body }) => {
    if (path.endsWith('/wham/usage')) {
      const limited = !released && Date.now() < resetsAtMs;
      return { status: 200, body: { plan_type: 'plus', rate_limit: {
        allowed: !limited,
        limit_reached: limited,
        primary_window: { used_percent: limited ? 100 : 10, limit_window_seconds: 18_000,
          reset_at: Math.ceil((limited ? resetsAtMs : Date.now() + 18_000_000) / 1000) },
      } } };
    }
    if (path !== '/turn') return { status: 503, body: {} };
    const request = JSON.parse(body) as (typeof requests)[number];
    if ((sharedProfileId || sharedSession) && request.accessToken === ownerToken) {
      ownerTurns.push(request);
      if (sharedSession && (request.prompt.endsWith(ownerInterrupted) || request.prompt.endsWith(interrupted))) {
        resetsAtMs ||= Date.now() + 240_000;
        return { status: 429, body: {
          message: 'You’ve hit your usage limit.', codexErrorInfo: 'usageLimitExceeded',
          additionalDetails: null, misalignment: null, resetsAtMs,
        } };
      }
      return { status: 200, body: {} };
    }
    requests.push(request);
    if (request.accessToken !== accessToken && !(change && request.accessToken === replacementToken)) {
      return { status: 401, body: {} };
    }
    if (!released && request.accessToken === limitToken && request.prompt.endsWith(interrupted)) {
      resetsAtMs ||= Date.now() + (checksEarly ? 240_000 : 75_000);
      if (Date.now() < resetsAtMs) return { status: 429, body: {
        message: 'You’ve hit your usage limit.', codexErrorInfo: 'usageLimitExceeded',
        additionalDetails: null, misalignment: null, resetsAtMs,
      } };
    }
    return { status: 200, body: {} };
  } });
  onTestFinished(() => vendor.stop());

  const testDir = createRunDirs({ runLabel: 'codex-guest-usage-limit' }).testDir(randomUUID());
  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    serverEnv: {
      ...(encryption === 'plain' ? {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      } : {}),
      ...(sharedSession ? {
        HAPPIER_FEATURE_SHARING_SESSION__ENABLED: '1',
        HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
        HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
      } : {}),
    },
  });
  onTestFinished(() => fixture.stop());
  const accountMode = encryption === 'plain' ? { encryptionMode: 'plain' as const } : {};
  const owner = await fixture.createAccount('owner', accountMode);
  const guest = await fixture.createAccount('guest', accountMode);
  await fixture.claimHomeOwner(owner);
  const ownerId = readAccountIdFromToken(owner.auth.token);
  const guestId = readAccountIdFromToken(guest.auth.token);
  if (!ownerId || !guestId) throw new Error('Expected both Accounts to have an id');
  const team = TeamCreationResultV1Schema.parse(await accept(owner, 'teams.create', { v: 1, name: 'Shared computer',
    initialOwnerAccountId: ownerId, requestKey: randomUUID() }));
  await accept(owner, 'teams.members.add', { v: 1, teamId: team.id, accountId: guestId, role: 'member', historyAccess: 'all_existing' });

  const baseUrl = fixture.server.baseUrl;
  if (sharedSession) {
    await setUsername(baseUrl, owner.auth.token, 'wait_owner');
    await setUsername(baseUrl, guest.auth.token, 'wait_guest');
    await addFriend(baseUrl, owner.auth.token, guestId);
    await addFriend(baseUrl, guest.auth.token, ownerId);
  }
  const serviceId = 'openai-codex' as const;
  const service = resolveQualifiedConnectedAccountServiceForLegacyServiceId(serviceId);
  const serviceKey = buildQualifiedPluginContributionKey(service);
  const account = { serverBaseUrl: baseUrl, auth: guest.auth };
  const profile = { serviceId, profileId, providerEmail: 'guest@example.test', idToken: null };
  const profiles = change ? [profile, { ...profile, profileId: replacementProfileId, providerEmail: 'other@example.test' }] : [profile];
  const savePreference = async (person: Person, preference: 'ask' | 'wait') => {
    const settings = { usageLimitRecoveryPreference: preference, usageLimitRecoverySettingsV1: { v: 1, mode: 'ask' } } as const;
    if (encryption === 'plain') {
      await upsertPlainAccountSettingsV2({ baseUrl, token: person.auth.token, settings });
      return;
    }
    const material = resolveCliAccountScopedCryptoMaterial(person.credentials);
    if (!material?.contentRoot) throw new Error('Expected the person’s encrypted Account material');
    await upsertEncryptedAccountSettingsV2({ baseUrl, token: person.auth.token, material, settings });
  };
  if (laterChoice) await savePreference(owner, 'ask');
  const settings = laterChoice
    ? { usageLimitRecoveryPreference: 'ask', usageLimitRecoverySettingsV1: { v: 1, mode: 'ask' } } as const
    : { usageLimitRecoverySettingsV1: { v: 1, mode: 'auto_wait' } } as const;
  if (encryption === 'plain') {
    await upsertPlainAccountSettingsV2({ baseUrl, token: guest.auth.token, settings });
    await createConnectedServiceProfile({ ...profile, fixture: { ...account, accountMode: 'plain' } });
  } else {
    const material = resolveCliAccountScopedCryptoMaterial(guest.credentials);
    if (!material?.contentRoot) throw new Error('Expected the encrypted guest’s Account material');
    await upsertEncryptedAccountSettingsV2({ baseUrl, token: guest.auth.token, material, settings });
    for (const profile of profiles) {
      await createConnectedServiceProfile({ ...profile, fixture: {
        ...account, accountSecret: guest.auth.accountSigningSeed,
        ...(material.type === 'dataKey' ? { machineKey: material.machineKey } : {}), contentRoot: material.contentRoot,
      } });
    }
  }
  const bindingsFor = (id: string) => ({ v: 2, bindingsByServiceId: {
    [serviceKey]: { source: 'connected', selection: 'profile', profileId: id },
  } } as const);
  const connectedServices = bindingsFor(profileId);
  const automaticBindings = { v: 2, bindingsByServiceId: { [serviceKey]: { source: 'native' } } } as const;

  if (sharedSession && encryption === 'plain') {
    await createConnectedServiceProfile({
      ...profile, accessToken: ownerToken, providerEmail: 'owner@example.test',
      fixture: { serverBaseUrl: baseUrl, auth: owner.auth, accountMode: 'plain' },
    });
  }
  if (sharedProfileId || (sharedSession && encryption === 'e2ee')) {
    const ownerMaterial = resolveCliAccountScopedCryptoMaterial(owner.credentials);
    if (!ownerMaterial?.contentRoot) throw new Error('Expected the computer owner’s encrypted Account material');
    await createConnectedServiceProfile({
      ...profile, profileId: sharedSession ? profileId : replacementProfileId, accessToken: ownerToken, providerEmail: 'owner@example.test',
      fixture: { serverBaseUrl: baseUrl, auth: owner.auth, accountSecret: owner.auth.accountSigningSeed,
        ...(ownerMaterial.type === 'dataKey' ? { machineKey: ownerMaterial.machineKey } : {}), contentRoot: ownerMaterial.contentRoot },
    });
  }

  const agentDir = join(testDir, 'agent');
  await mkdir(agentDir, { recursive: true });
  const script = await writeFakeCodexAppServerScript({
    dir: agentDir, requestLogPath: join(agentDir, 'requests.jsonl'),
    chatgptTurnUrl: new URL('/turn', vendor.tokenUrl).href, persistThreadRollouts: true,
  });
  const preload = pathToFileURL(join(repoRootDir(), 'packages/tests/src/fixtures/fake-codex-vendor-api.mjs')).href;
  const machine = await fixture.enrollDaemon(owner, { preserveRuntimeOnRestart: action === 'restart-and-check', env: {
    CODEX_HOME: join(agentDir, 'codex'), HAPPIER_CODEX_APP_SERVER_BIN: script, HAPPIER_CODEX_PATH: script,
    HAPPIER_E2E_FAKE_CODEX_VENDOR_URL: vendor.tokenUrl, NODE_OPTIONS: `${fixture.sourceOptions} --import ${preload}`,
  } });
  await accept(owner, 'machines.access.grant.set', {
    ...machine.target, principal: { kind: 'account', accountId: guestId }, level: 'view', accessClass,
  });
  if (accessClass === 'full') await accept(owner, 'machines.access.prepareKeys', machine.target);

  const spawn = async (execute: Person['executeAsPerson'], bindings: typeof connectedServices) => {
    const updatedAtMs = Date.now();
    const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, await execute('session.spawn_new', {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      permissionMode: 'read-only', approvalProfileId: null, connectedServices: bindings, terminal: { mode: 'plain' },
      configuration: { mode: { value: null, updatedAtMs },
        model: { value: 'gpt-5.4', updatedAtMs, selectionSource: 'explicit' },
        permissionIntent: { value: 'read-only', updatedAtMs }, options: {} },
    }));
    const session = started.ok ? SessionSpawnNewActionResultV1Schema.parse(started.result) : undefined;
    if (session?.type !== 'success') throw new Error(`Session start: ${JSON.stringify(started)}`);
    return session.sessionId;
  };
  if (sharedProfileId) {
    await owner.withPersonActionClient(async execute => {
      const sessionId = await spawn(execute, bindingsFor(replacementProfileId));
      expect(await execute('session.message.send', { sessionId, message: 'Owner’s own conversation.', reply: 'none' })).toMatchObject({ ok: true });
      await waitForApi(async () => (await fetchSessionV2(baseUrl, owner.auth.token, sessionId)).latestTurnStatus === 'completed',
        { context: 'the computer owner’s first vendor Turn', timeoutMs: 110_000, failFast: true });
      expect(ownerTurns).toMatchObject([{ accessToken: ownerToken, nativeHome: expect.any(String) }]);
    });
  }

  const surface = laterChoice === 'app' ? 'appShell' : 'coreAction';
  const sendFromCli = async (person: Person, sessionId: string, message: string, localId: string) => {
    const cli = await person.actionsFromAccountCli();
    return cli.execute('session.message.send', { sessionId, message, localId, reply: 'none' });
  };
  const sharedStart = sharedSession ? await owner.withPersonActionClient(async (execute, compose) => {
    const id = await spawn(execute, connectedServices);
    expect(await execute('session.message.send', {
      sessionId: id, message: 'Warm up in the shared owner session.', reply: 'none',
    })).toMatchObject({ ok: true });
    const read = () => fetchSessionV2(baseUrl, owner.auth.token, id);
    await waitForApi(async () => (await read()).latestTurnStatus === 'completed',
      { context: 'the shared Session’s initial Turn', timeoutMs: 110_000, failFast: true });
    expect(await execute('session.access.grant.set', {
      sessionId: id, subject: { kind: 'account', accountId: guestId }, accessLevel: 'edit', canApprovePermissions: false,
    })).toMatchObject({ ok: true });
    if (laterChoice === 'app') expect(await compose(id, ownerInterrupted)).toMatchObject({ type: 'success' });
    else expect(await sendFromCli(owner, id, ownerInterrupted, randomUUID())).toMatchObject({ ok: true });
    await waitForApi(async () => (await read()).latestTurnStatus === 'failed',
      { context: 'the owner’s later Turn hits the account limit', timeoutMs: 110_000, failFast: true });
    expect(ownerTurns.at(-1)?.prompt).toContain(ownerInterrupted);
    expect((await read()).lastRuntimeIssue).toMatchObject({ source: 'usage_limit' });
    const ownerTurnId = (await read()).latestTurnId;
    const ownerResetAtMs = resetsAtMs;
    const observeThrough = Date.now() + 8_000;
    const readOwnerWait = async () => {
      const wait = readSessionUsageLimitWaitFromMetadata((await owner.readSessionCrypto(id)).storedMetadata);
      return wait?.resetAtMs === ownerResetAtMs && isPendingUsageLimitRecoveryStatus(wait.status) ? wait : null;
    };
    await waitForApi(async () => !!await readOwnerWait() || Date.now() >= observeThrough,
      { context: 'the owner’s recovery decision', timeoutMs: 15_000, failFast: true });
    const ownerWait = await readOwnerWait();
    if (ownerWait) {
      const { issueFingerprint, armedAtMs, runtimeAuthRecoveryAttemptId } = ownerWait;
      expect(await execute(SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.waitResumeCancel, {
        sessionId: id, issueFingerprint, armedAtMs, runtimeAuthRecoveryAttemptId,
      })).toMatchObject({ ok: true, result: { ok: true, status: 'cancelled' } });
    }
    resetsAtMs = 0;
    return { id, ownerTurnId, ownerWaitStatus: ownerWait?.status ?? null };
  }, { surface }) : undefined;

  await guest.withPersonActionClient(async (execute, compose) => {
    const sessionId = sharedStart?.id ?? await spawn(execute, connectedServices);
    const reader = sharedSession ? owner : guest;
    const token = reader.auth.token;
    const readSession = () => fetchSessionV2(baseUrl, token, sessionId);
    const readWait = async () => {
      const { storedMetadata } = await reader.readSessionCrypto(sessionId);
      return readSessionUsageLimitWaitFromMetadata(storedMetadata);
    };
    const isWaitingForReset = async () => {
      const wait = await readWait();
      return !!wait && isPendingUsageLimitRecoveryStatus(wait.status) && wait.resetAtMs === resetsAtMs;
    };
    const hasIndexedPlainWait = async () => {
      const response = await fetchJson(`${baseUrl}${SESSION_USAGE_LIMIT_WAITS_PATH_V1}?sessionId=${encodeURIComponent(sessionId)}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.status).toBe(200);
      const wait = SessionUsageLimitWaitPageV1Schema.parse(response.data).waits[0];
      return !!wait && wait.status !== 'cleared' && isPendingUsageLimitRecoveryStatus(wait.status) && wait.dueAtMs === resetsAtMs;
    };
    const until = (context: string, predicate: () => boolean | Promise<boolean>) =>
      waitForApi(predicate, { context, timeoutMs: 110_000, failFast: true });
    const send = async (message: string) => {
      expect(await execute('session.message.send', { sessionId, message, reply: 'none' })).toMatchObject({ ok: true });
    };
    expect((await reader.readSessionCrypto(sessionId)).metadata).toMatchObject({ connectedServices });
    if (!sharedSession && (change !== 'before-limit' || sharedProfileId)) {
      await send('Warm up before reaching the account limit.');
      await until('the initial reply on the guest’s account', async () => (await readSession()).latestTurnStatus === 'completed');
    }
    const pickAccount = async (automatic = false) => {
      const accountLifetime = captureActiveServerAccountScopeLifetime();
      if (!accountLifetime) throw new Error('The guest App is signed out');
      const { serverId } = accountLifetime.scope;
      const sync = getSyncSingleton();
      await sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, forceRefresh: true, hydrateMessages: false });
      const opened = selectHomeQualifiedSession(storage.getState(), sessionId, serverId, serverId);
      if (!opened) throw new Error('The guest App did not open the Session');
      const { machineId } = machine.target;
      if (!automatic) {
        const refusal = await preparePickedSessionConnectedAccount({
          scope: accountLifetime.scope, sessionId, encryptionMode: opened.encryptionMode, start: opened[SESSION_OWNER_METADATA_PROJECTION],
          pick: { machineId, ref: { service, accountId: replacementProfileId } },
        });
        expect(refusal).toBeUndefined();
      }
      const bindings = automatic ? automaticBindings : bindingsFor(replacementProfileId);
      const result = await execute(SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, {
        sessionId, machineId, routing: { agentId: 'codex', selectedServiceId: serviceKey, bindings },
      });
      const picked = await settleGuestSessionConnectedServiceAuthSwitch(result, {
        bindings, writeOwnerMetadata: update => sync.patchSessionMetadataWithRetry(sessionId, update, { accountLifetime, serverId }),
      });
      expect(picked).toMatchObject({ ok: true });
      expect((await guest.readSessionCrypto(sessionId)).metadata).toMatchObject({ connectedServices: bindings });
      if (automatic) expect((await readSession()).active).toBe(true);
      else await until('the runner with the previous account has stopped', async () => !(await readSession()).active);
    };
    if (change === 'before-limit' || change === 'automatic') await pickAccount(change === 'automatic');
    const readIntent = () => readRuntimeAuthRecoveryIntent({
      fixture: { daemonHomeDir: machine.homeDir, serverId: machine.cliServerId }, sessionId, serviceId, profileId: limitProfileId, groupId: null,
    });
    const readRecoveryDiagnostics = async () => {
      const directory = join(machine.homeDir, 'logs');
      const logs = await Promise.all((await readdir(directory)).filter(name => name.endsWith(DAEMON_LOG_SUFFIX))
        .map(name => readFile(join(directory, name), 'utf8')));
      return logs.join('\n').split('\n').filter(line => line.includes(sessionId)
        && line.includes('runtime_auth_recovery_')).slice(-20)
        .map(line => ({
          event: /runtime_auth_recovery_\w+/u.exec(line)?.[0],
          reason: /"reason":\s*"([a-z_]+)"/u.exec(line)?.[1],
        }));
    };
    const laterLocalId = randomUUID();
    if (laterChoice) await savePreference(guest, 'wait');
    const composed = change === 'before-limit' || laterChoice === 'app' ? await compose(sessionId, interrupted) : undefined;
    if (composed) expect(composed).toMatchObject({ type: 'success' });
    else if (laterChoice === 'cli') expect(await sendFromCli(guest, sessionId, interrupted, laterLocalId)).toMatchObject({ ok: true });
    else await send(interrupted);
    try {
      await until('the guest’s failed Turn', async () => {
        const session = await readSession();
        return session.latestTurnStatus === 'failed'
          && (!sharedStart || session.latestTurnId !== sharedStart.ownerTurnId)
          && (sharedSession ? ownerTurns : requests).some(request => request.prompt.endsWith(interrupted));
      });
      if (sharedStart) {
        expect((await readSession()).lastRuntimeIssue).toMatchObject({
          source: 'usage_limit',
          usageLimit: { resetAtMs: resetsAtMs, connectedService: { serviceId: serviceKey, profileId, groupId: null } },
        });
        expect.soft(sharedStart.ownerWaitStatus, 'Ask chosen by the owner at the preceding limit').toBeNull();
        const untilObserved = Date.now() + 8_000;
        await until('the guest’s recovery decision', async () => await isWaitingForReset() || Date.now() >= untilObserved);
        expect(await isWaitingForReset(), 'Ask chosen by the owner also applies to the guest’s message').toBe(false);
        return;
      }
      if (encryption === 'plain') await until('the indexed wait for the vendor reset', hasIndexedPlainWait);
      await until('the Session card wait for the vendor reset', isWaitingForReset);
    } catch (error) {
      const { latestTurnStatus, lastRuntimeIssue } = await readSession();
      const queue = await listPendingQueueV2({ baseUrl, token, sessionId, includeDiscarded: true });
      const { pendingActivationAuthorization } = await readSession();
      const names = (await readdir(join(machine.homeDir, 'logs'))).filter(name => name.endsWith(DAEMON_LOG_SUFFIX));
      const logs = (await Promise.all(names.map(name => readFile(join(machine.homeDir, 'logs', name), 'utf8')))).join('\n');
      const reopen = logs.split('\n').filter(line => /could not be reopened|keeps waiting|selected connected account|no eligible input|reopen.*refus/i.test(line)).slice(-20)
        .map(line => line.slice(0, 384));
      throw new Error(JSON.stringify({
        composed, pendingActivationAuthorization, reopen,
        delivery: queue.data.pending?.map(row => ({
          status: row.status,
          requestedAction: 'requestedAction' in row ? row.requestedAction : undefined,
          deliveryStatus: 'deliveryStatus' in row ? row.deliveryStatus : undefined,
        })),
        latestTurnStatus, lastRuntimeIssue, wait: (await readWait())?.status, intent: !!await readIntent(),
        prompts: requests.length,
        vendorReceivedInterruptedInput: (sharedSession ? ownerTurns : requests).some(request => request.prompt.endsWith(interrupted)),
        vendorAccounts: (sharedSession ? ownerTurns : requests).map(request => request.accessToken),
        resetsAtMs, ownerWaitStatus: sharedStart?.ownerWaitStatus, recovery: await readRecoveryDiagnostics(),
      }), { cause: error });
    }
    if (laterChoice === 'cli') {
      await until('the recorded recovery attempt', async () => !!(await readWait())?.runtimeAuthRecoveryAttemptId);
      const before = await readWait();
      await savePreference(guest, 'ask');
      const repeat = await sendFromCli(guest, sessionId, interrupted, laterLocalId);
      expect(repeat).toMatchObject({ ok: true, result: { status: 'alreadyAccepted', localId: laterLocalId } });
      expect(await readWait()).toMatchObject({
        runtimeAuthRecoveryAttemptId: before?.runtimeAuthRecoveryAttemptId, resetAtMs: before?.resetAtMs,
      });
    }
    const failed = await readSession();
    expect(failed.lastRuntimeIssue).toMatchObject({
      source: 'usage_limit',
      usageLimit: { resetAtMs: resetsAtMs, connectedService: { serviceId: serviceKey, profileId: limitProfileId, groupId: null } },
    });
    if (sharedSession) return;
    const crypto = await guest.readSessionCrypto(sessionId);
    expect(crypto.metadata).toMatchObject({ machineId: machine.target.machineId,
      connectedServices: change === 'automatic' ? automaticBindings : bindingsFor(limitProfileId) });
    expect(await readIntent()).toMatchObject({ sessionId, profileId: limitProfileId });
    const accountsBeforeReset = change === 'before-limit' && !sharedProfileId ? [limitToken] : [accessToken, limitToken];
    expect(requests.map(request => request.accessToken)).toEqual(accountsBeforeReset);
    if (sharedProfileId) {
      const ownerTurn = ownerTurns[0];
      const firstGuestTurn = requests[0];
      const resumedGuestTurn = requests[1];
      if (!ownerTurn || !firstGuestTurn || !resumedGuestTurn) throw new Error('Expected one owner Turn and two guest Turns');
      expect(resumedGuestTurn.threadId).toBe(firstGuestTurn.threadId);
      expect(resumedGuestTurn.nativeHome).not.toBe(ownerTurn.nativeHome);
      const ownerRollouts = await readdir(join(ownerTurn.nativeHome, 'sessions'), { recursive: true });
      const guestRollouts = await readdir(join(resumedGuestTurn.nativeHome, 'sessions'), { recursive: true });
      expect(ownerRollouts.some(path => path.endsWith(`-${resumedGuestTurn.threadId}.jsonl`))).toBe(false);
      expect(guestRollouts.some(path => path.endsWith(`-${resumedGuestTurn.threadId}.jsonl`))).toBe(true);
    }
    if (change === 'automatic') expect(requests[1]?.pid).toBe(requests[0]?.pid);

    if (change === 'while-waiting' || action === 'stop' || action === 'cancel') {
      const wait = await readWait();
      if (!wait) throw new Error('The guest’s current wait is missing');
      const queueAddress = { baseUrl, token, sessionId };
      const readQueue = async () => {
        const { status, data } = await listPendingQueueV2({ ...queueAddress, includeDiscarded: true });
        expect(status).toBe(200);
        return data.pending?.map(({ localId, status, content, discardedAt }) => ({ localId, status, content, discardedAt }));
      };
      const localIds = action === 'stop' || action === 'cancel' ? [randomUUID(), randomUUID()] : [];
      for (const localId of localIds) {
        await sendUserMessage({ fixture: { ...account, accountSecret: guest.auth.accountSigningSeed },
          sessionId, credentials: guest.credentials, text: `Keep this message ${localId}`, localId,
          requestedAction: { v: 1, kind: 'enqueue' },
        });
      }
      const pendingBefore = await readQueue();
      expect(pendingBefore?.map(({ localId, status }) => ({ localId, status }))).toEqual(
        localIds.map(localId => ({ localId, status: 'queued' })),
      );
      if (change === 'while-waiting') {
        await pickAccount();
      } else if (action === 'stop') {
        expect(await execute('session.stop', { sessionId })).toMatchObject({ ok: true });
      } else {
        const { issueFingerprint, armedAtMs, runtimeAuthRecoveryAttemptId } = wait;
        expect(await execute(SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.waitResumeCancel, {
          sessionId, issueFingerprint, armedAtMs, runtimeAuthRecoveryAttemptId,
        })).toMatchObject({ ok: true, result: { ok: true, status: 'cancelled' } });
      }
      expect(Date.now()).toBeLessThan(resetsAtMs);
      // Observe the vendor and queue through the time at which this attempt could next run.
      const observeThrough = Math.max(resetsAtMs, wait.nextCheckAtMs ?? 0) + 10_000;
      await until('the wait’s scheduled check passes without a continuation or a queued message', async () => {
        expect(requests).toHaveLength(2);
        expect(await readQueue()).toEqual(pendingBefore);
        return Date.now() >= observeThrough;
      });
      if (action === 'cancel') {
        expect((await readSession()).active).toBe(true);
        const fresh = 'An ordinary Send after cancelling the wait.';
        expect(await compose(sessionId, fresh)).toMatchObject({ type: 'success' });
        await until('the same runner sends the older Pending inputs followed by the new Send', async () =>
          requests.slice(2).some(request => request.prompt.includes(fresh)) && (await readSession()).latestTurnStatus === 'completed');
        const sent = requests.slice(2);
        expect(sent.every(request => request.pid === requests[0]?.pid && request.accessToken === accessToken)).toBe(true);
        const texts = [...localIds.map(id => `Keep this message ${id}`), fresh];
        const transcript = sent.map(request => request.prompt).join('\n');
        expect(texts.map(value => transcript.split(value).length - 1)).toEqual([1, 1, 1]);
        expect(texts.map(value => transcript.indexOf(value))).toEqual(texts.map(value => transcript.indexOf(value)).sort((a, b) => a - b));
      }
      return;
    }

    if (action === 'restart-and-check') {
      await machine.restart('graceful');
      const restartedIntent = await readIntent();
      expect(restartedIntent).toMatchObject({ sessionId, profileId: limitProfileId });
      expect(await isWaitingForReset()).toBe(true);
    }
    if (checksEarly) {
      expect(Date.now()).toBeLessThan(resetsAtMs);
      released = true;
      const result = await execute(SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.checkNow, { sessionId });
      if (!result.ok) throw new Error(`Check now refused: ${JSON.stringify({ result, recovery: await readRecoveryDiagnostics() })}`);
    }

    try {
      await until('Codex finishes the interrupted Turn', async () => {
        const latest = await readSession();
        return latest.latestTurnStatus === 'completed' && latest.latestTurnId !== failed.latestTurnId;
      });
    } catch (error) {
      throw new Error(JSON.stringify({
        recovery: await readRecoveryDiagnostics(), vendorTurns: requests.length,
        latestTurnStatus: (await readSession()).latestTurnStatus, wait: await readWait(),
        intentStatus: (await readIntent())?.status ?? null,
      }), { cause: error });
    }
    expect(requests.map(request => request.accessToken)).toEqual([...accountsBeforeReset, limitToken]);
    expect(requests.at(-1)?.prompt).toContain('Continue where you left off');
  }, { surface });
}, 600_000);
