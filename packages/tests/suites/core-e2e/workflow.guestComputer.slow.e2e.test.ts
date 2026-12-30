// @happier-test-required-tools docker

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { installBundledPluginUiDeclarationsForTests, installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary, observeUiAccountsKeptElsewhere } from '@happier-tests/ui-action-client';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { SharedSavedSecretMutationOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { InternalTaskMutationOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { AutomationV3RunListResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { QualifiedConnectedAccountCredentialMutationSuccessV4Schema, QualifiedConnectedAccountCredentialMutationV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountCredentialMutationV4';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { ExecutionRunStartResponseSchema as DetachedRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { LaunchProfileArtifactReferenceV1Schema } from '@happier-dev/protocol/launchProfiles/launchProfileArtifactV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { HomeGovernancePolicyProjectionV1Schema, HomeGovernanceProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { ProviderConnectionIdSchema, normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { WorkflowDefinitionCreateResultV1Schema, WorkflowInvocationGetResultV1Schema, WorkflowInvocationListResultV1Schema, WorkflowRunGetResultV1Schema, WorkflowRunListResultV1Schema, WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerListResultV1Schema, WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../../../plugins/triage/src/internalTasks/configuration';
import { projectBundledPluginUiDeclaration } from '../../../../apps/cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';
import { readIndexedBundledDeclarationManifest } from '../../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { prepareSavedSecretResourceCreateForOperation } from '../../../../apps/cli/src/settings/secrets/hydrateSavedSecretCatalog';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { buildTestAccountCliAuthCredentials } from '../../src/testkit/cliAuth';
import { createIsolatedFakeClaudeControlShim, fakeClaudeEchoResponseText, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { createOwnAcpAgent } from '../../src/testkit/ownAcpAgent';
import { repoRootDir } from '../../src/testkit/paths';
import { pairRecoveryMachineFixture } from '../../src/testkit/recoveryMachinePairing';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';

const FEATURES = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
const SERVICE = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
const onAccount = (binding: Readonly<Record<string, string>>) => ({ v: 2, bindingsByServiceId: { [buildQualifiedPluginContributionKey(SERVICE)]: { source: 'connected', ...binding } } });
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const modes = ['plain', 'encrypted'] as const;
type Mode = typeof modes[number];
type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;
type Execute = Parameters<Parameters<Person['withPersonActionClient']>[0]>[0];
const document = (text: string) => ({ text, references: [], attachments: [] });

let fixture: ProjectDaemonFixture;
let testDir: string;
let people: Record<Mode, Readonly<{ owner: Person; guest: Person; stranger: Person }>>;
const restore: (() => void)[] = [];

function accountIdOf(person: Person) {
  const accountId = readAccountIdFromToken(person.credentials.token);
  if (!accountId) throw new Error('Fixture credential omitted its Account');
  return accountId;
}

async function accept(person: Person, actionId: ActionId, input: unknown) {
  const settled = await person.executeAsPerson(actionId, input);
  if (!settled.ok) throw new Error(`${actionId} refused: ${JSON.stringify(settled)}`);
  return settled.result;
}

/** The person connects an AI account of their own, sealed the way their Account keeps its content, or gives a connected one a new key. */
async function connectAccount(person: Person, replaces?: Readonly<{ ref: Readonly<{ service: typeof SERVICE; accountId: string }>; credentialRevision: string }>) {
  const headers = { Authorization: `Bearer ${person.credentials.token}` };
  const { mode: accountMode, accountScopedWriteV2At } = AccountEncryptionCurrentnessResponseSchema.parse((await fetchJson<unknown>(
    new URL(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, fixture.server.baseUrl).href, { headers })).data);
  const key = `sk-ant-synthetic-${randomUUID()}`;
  const ref = replaces?.ref ?? { service: SERVICE, accountId: randomUUID() };
  const metadata = { displayName: 'Own Anthropic key', providerIdentity: { accountId: ref.accountId } };
  const payload = projectQualifiedConnectedAccountCredentialPlaintextV1({ ref, authenticationModeId: 'api-key',
    payload: { v: 1, values: { token: key } }, metadata, now: Date.now() });
  const material = resolveCliAccountScopedCryptoMaterial(person.credentials);
  if (accountMode === 'e2ee' && !material) throw new Error('An encrypted Account seals its accounts');
  const content = sealQualifiedConnectedAccountContentEnvelope(accountMode === 'plain' ? { kind: 'credential', accountMode, payload, randomBytes }
    : { kind: 'credential', accountMode, material: material!, writePolicy: admitAccountWritePolicy({ mode: accountMode, accountScopedWriteV2At: accountScopedWriteV2At ?? null }), payload, randomBytes });
  const saved = await fetchJson<unknown>(`${fixture.server.baseUrl}/v4/connect/qualified/credential`, { method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(QualifiedConnectedAccountCredentialMutationV4Schema.parse({
      ref, authenticationModeId: 'api-key', content, metadata, expectedCredentialRevision: replaces?.credentialRevision ?? null,
      ...(replaces ? { expectedConfigurationRevision: null } : {}) })) });
  expect(saved.status, JSON.stringify(saved.data)).toBe(200);
  const { credentialRevision } = QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(saved.data);
  return { key, ref, credentialRevision, choice: onAccount({ selection: 'profile', profileId: ref.accountId }) };
}

/** Whose Session the Home keeps, and which kind of key copy its owner holds. */
function storedSession(sessionId: string) {
  const database = new DatabaseSync(join(fixture.server.dataDir, 'happier-server-light.sqlite'), { readOnly: true });
  try {
    const row = database.prepare(`SELECT accountId, encryptedDataKey FROM Session LEFT JOIN SessionDataKeyEnvelope
      ON sessionId = id AND recipientAccountId = accountId WHERE id = ?`).get(sessionId);
    return { accountId: row?.accountId, keyCopy: row?.encryptedDataKey instanceof Uint8Array ? row.encryptedDataKey[0] : null };
  } finally { database.close(); }
}

async function filesContaining(directory: string, values: readonly string[]) {
  const files = (await readdir(directory, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile());
  const found = await Promise.all(files.map(async entry => {
    const path = join(entry.parentPath, entry.name);
    const bytes = await readFile(path).catch(() => Buffer.alloc(0));
    return values.some(value => bytes.includes(value)) ? path : null;
  }));
  return found.filter(path => path !== null);
}

beforeAll(async () => {
  restore.push(installPersonFirstUseAnswerBoundary(), installPersonTransientConfirmationBoundary());
  // The App ships Claude's declaration, which says what of a sign-in may be lent. This test App has no packaged plugins.
  const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
    join(repoRootDir(), 'apps/cli/assets/bundled-plugin-manifests/claude.json')));
  restore.push(installBundledPluginUiDeclarationsForTests([await projectBundledPluginUiDeclaration({
    packageName: '@happier-dev/plugins-claude', packageVersion: manifest.version, manifest, artifactGraphs: [] })]));
  testDir = createRunDirs({ runLabel: 'core' }).testDir(`guest-workflow-${randomUUID()}`);
  fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    serverEnv: { ...FEATURES, HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
  const encrypted = { owner: await fixture.createAccount('encrypted-owner'), guest: await fixture.createAccount('encrypted-guest'),
    stranger: await fixture.createAccount('encrypted-stranger') };
  await fixture.claimHomeOwner(encrypted.owner);
  // The Home owner's recommendation decides whether the next new Accounts are encrypted.
  const home = HomeGovernanceProjectionV1Schema.parse(await accept(encrypted.owner, 'home.governance.get', {}));
  HomeGovernancePolicyProjectionV1Schema.parse(await accept(encrypted.owner, 'home.policy.set', {
    expectedRevision: home.policy.revision, confirmWidening: true,
    authenticationPolicy: { v: 1, permittedAccountModes: ['e2ee', 'plain'], recommendedProvisioningMode: 'plain' } }));
  const plain = { owner: await fixture.createAccount('plain-owner', { encryptionMode: 'plain' }),
    guest: await fixture.createAccount('plain-guest', { encryptionMode: 'plain' }),
    stranger: await fixture.createAccount('plain-stranger', { encryptionMode: 'plain' }) };
  const team = TeamSummaryV1Schema.parse(await accept(encrypted.owner, 'teams.create', { v: 1, name: 'Guest Workflow',
    initialOwnerAccountId: accountIdOf(encrypted.owner), requestKey: randomUUID() }));
  for (const person of [encrypted.guest, encrypted.stranger, ...Object.values(plain)]) {
    await accept(encrypted.owner, 'teams.members.add', { v: 1, teamId: team.id, accountId: accountIdOf(person),
      role: 'member', historyAccess: 'all_existing' });
  }
  people = { plain, encrypted };
}, 600_000);
// Every case enrolls computers of its own; kept running, they add up to more memory than one test runner has.
afterEach(async () => { await fixture?.stopDaemons(); }, 180_000);
afterAll(async () => { for (const undo of restore) undo(); await fixture?.stop(); }, 180_000);

it.each(['restricted', 'full'] as const)('finishes a pressed encrypted guest Workflow with %s access', async accessClass => {
  const { owner, guest } = people.encrypted;
  const agentDir = join(testDir, `pressed-${accessClass}`);
  await mkdir(agentDir, { recursive: true });
  await writeOpenCodeResponsesBoundary(agentDir, { echo: true });
  // Scoped starts require the custodian's signature over the enrolled installation keys.
  const pairingOwner = { ...owner, uiCredentials: buildTestAccountCliAuthCredentials({ auth: owner.auth, mode: 'legacy' }) };
  const machine = await fixture.enrollDaemon(pairingOwner, { env: { ...FEATURES, HAPPIER_OPENCODE_BACKEND_MODE: 'server',
    HAPPIER_OPENCODE_PATH: join(agentDir, process.platform === 'win32' ? 'opencode.cmd' : 'opencode') } });
  await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass,
    principal: { kind: 'account', accountId: accountIdOf(guest) } });
  if (accessClass === 'full') expect(await accept(owner, 'machines.access.prepareKeys', machine.target)).toEqual({ kind: 'prepared' });

  const { machineId } = machine.target;
  const onMachine = { executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir } } } as const;
  const openCode = { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } } as const;
  const prompt = `pressed-${accessClass}-${randomUUID()}`;
  const cliHome = join(agentDir, 'guest-cli');
  const enrolled = await pairRecoveryMachineFixture({
    homeUrl: fixture.actionServerApiUrl, cliHome, accountId: accountIdOf(guest), recoverySeed: guest.auth.accountSigningSeed,
    login: async (args, stdin) => {
      const login = await runCliJson({ testDir: agentDir, cliHomeDir: cliHome, label: 'guest-recovery-login',
        serverUrl: fixture.actionServerApiUrl, webappUrl: fixture.server.baseUrl,
        env: { ...process.env, NODE_OPTIONS: fixture.sourceOptions },
        launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true }, args: [...args, '--json'], stdin, acceptedExitCodes: [1],
      });
      if (!login.ok) throw new Error(`Guest recovery login refused: ${JSON.stringify(login.error)}`);
      return login.data;
    },
  });
  const act = async (execute: Execute, actionId: ActionId, input: unknown, placement?: typeof onMachine) => {
    const result = await execute(actionId, input, placement);
    if (!result.ok) throw new Error(`${actionId} refused: ${JSON.stringify(result)}`);
    return result.result;
  };
  const connectionId = ProviderConnectionIdSchema.parse(`pc_pressed_${accessClass}`);
  const modelId = 'guest-workflow-local';
  const { secretRef } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(
    await accept(guest, 'secrets.create', { name: prompt, kind: 'apiKey', value: `synthetic-${randomUUID()}` }));
  expect(await accept(guest, 'providers.connections.create_custom', {
    action: 'createCustom', connectionId, savedSecretId: secretRef, enable: false,
    template: normalizeCustomProviderTemplateV1({ name: prompt, protocol: 'openai-chat',
      baseUrl: 'http://127.0.0.1:1/v1', credentialStyle: 'bearer', catalog: 'manual' }), manualModels: [{ id: modelId }],
  })).toMatchObject({ status: 'success' });
  expect(await accept(guest, 'providers.connections.enabled.set', {
    action: 'setEnabled', scope: 'machine', enabled: true, connectionId, machineId,
  })).toMatchObject({ status: 'success' });
  const cli = await guest.actionsFromEnrolledCli({ homeDir: cliHome, cliServerId: enrolled.serverId,
    target: { serverId: fixture.serverId, machineId: enrolled.machineId } });
  const modelRef = { agentTargetKey: buildBackendTargetKeyV2(openCode), providerConnectionId: connectionId, modelId };

  const cliWorkflowRunId = await guest.withPersonActionClient(async execute => {
    const saved = WorkflowDefinitionCreateResultV1Schema.parse(await act(execute, 'workflow.definition.create', {
      definitionId: randomUUID(), metadata: { title: prompt }, definition: {
        version: 1, inputs: [], defaults: { agentTarget: openCode, permissionMode: 'read-only' }, blocks: [{
          kind: 'step', id: 'answer', document: document(prompt), input: [],
          execution: { conversation: { kind: 'fresh' }, ...(accessClass === 'full'
            ? { modelSelection: { v: 2, updatedAt: Date.now(), ref: { source: 'account_provider_connection', ...modelRef } } } : {}) }, result: { kind: 'text' },
        }],
      },
    }));
    const finishWorkflow = async (send: Execute, sender: string) => {
      const { run } = WorkflowRunStartResultV1Schema.parse(await act(send, 'workflow.run.start', {
        runId: randomUUID(), executionTarget: { kind: 'session' },
        source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision },
      }, onMachine));
      const observation = await act(send, 'workflow.run.wait', { runId: run.id, timeoutSeconds: 180, conditions: ['terminal', 'attention'] });
      const { invocationDetails } = WorkflowInvocationListResultV1Schema.parse(await act(
        send, 'workflow.run.invocations.list', { runId: run.id, includeContent: true },
      ));
      const step = invocationDetails?.find(row => row.progress.invocationPath.blockId === 'answer');
      expect(observation, JSON.stringify(step?.progress.reason)).toMatchObject({ observation: 'terminal', run: { id: run.id, state: 'succeeded' } });
      expect(step?.index.lifecycle).toBe('completed');
      const execution = step?.progress.execution;
      if (execution?.kind !== 'session') throw new Error(`${sender} Workflow did not start a Session`);
      expect(storedSession(execution.sessionId)).toEqual({ accountId: accountIdOf(guest), keyCopy: 2 });
      expect(step?.progress.result).toEqual(expect.stringContaining('Answer to '));
      expect(step?.progress.result).toEqual(expect.stringContaining(prompt));
      return run.id;
    };
    const failures: Error[] = [];
    try {
      await finishWorkflow(execute, 'App');
    } catch (cause) {
      failures.push(new Error('App saved Workflow failed', { cause }));
    }
    let cliRunId: string | undefined;
    try {
      if (accessClass === 'full') {
        cliRunId = await finishWorkflow(cli.execute, 'CLI');
      } else {
        const marker = `detached-${prompt}`;
        const { runId } = DetachedRunStartResponseSchema.parse(await act(cli.execute, 'execution.run.start', {
          sessionId: null, cwd: machine.workspaceDir, intent: 'agent', backendTarget: openCode, modelSelection: modelRef,
          instructions: marker, permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
        }, onMachine));
        expect(await act(cli.execute, 'execution.run.wait', { sessionId: null, runId, timeoutSeconds: 120 }, onMachine))
          .toMatchObject({ ok: true, status: 'succeeded', result: { run: { runId } } });
        expect(await readFile(join(agentDir, 'native-opencode-prompts.log'), 'utf8')).toContain(marker);
      }
    } catch (cause) {
      failures.push(new Error('Recovery-signed CLI launch failed', { cause }));
    }
    if (failures.length) throw new AggregateError(failures, 'Guest actions failed');
    expect(await readFile(join(agentDir, 'native-opencode-prompts.log'), 'utf8')).toContain(prompt);
    return cliRunId;
  });
  if (cliWorkflowRunId) {
    expect(await owner.executeAsPerson('workflow.run.get', { runId: cliWorkflowRunId })).toMatchObject({ ok: false });
  }
});

it.each(modes)("WAITDATE lets a Full guest retry a later interrupted step without reopening an expired wait (%s)", async mode => {
  const { owner, guest, stranger } = people[mode];
  const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, `guest-exit-${mode}`),
    captureEnvironmentKeys: [], logFullStdin: true, scenario: 'echo-user-text', keepLaunchConfigDir: true });
  const runnerSignIns = Object.fromEntries(Object.keys(process.env).filter(name => /^(?:ANTHROPIC|CLAUDE)/u.test(name)).map(name => [name, undefined]));
  const machine = await fixture.enrollDaemon(owner, { env: { ...runnerSignIns, ...FEATURES, HAPPIER_CLAUDE_PATH: agent.executablePath } });
  await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'full',
    principal: { kind: 'account', accountId: accountIdOf(guest) } });
  if (mode === 'encrypted') expect(await accept(owner, 'machines.access.prepareKeys', machine.target)).toEqual({ kind: 'prepared' });

  const { machineId } = machine.target;
  const onMachine = { executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir } } } as const;
  const act = async (execute: Execute, actionId: ActionId, input: unknown) => {
    const settled = await execute(actionId, input, onMachine);
    if (!settled.ok) throw new Error(`${actionId} refused: ${JSON.stringify(settled)}`);
    return settled.result;
  };
  const loadRun = async (execute: Execute, runId: string) =>
    WorkflowRunGetResultV1Schema.parse(await act(execute, 'workflow.run.get', { runId })).run;
  const loadInvocations = async (execute: Execute, runId: string) =>
    WorkflowInvocationListResultV1Schema.parse(await act(execute, 'workflow.run.invocations.list', { runId, includeContent: true })).invocationDetails ?? [];
  const readComputerStep = async (input: { runId: string; invocationId: string }) => {
    const [{ executeOriginalAccountMachineAction }, { captureLazyActionAccountContext }, { getActiveServerSnapshot }] =
      await Promise.all([
        import('../../../../apps/ui/sources/sync/api/externalActionAccountTransport'),
        import('../../../../apps/ui/sources/sync/ops/actions/actionAccountContext'),
        import('../../../../apps/ui/sources/sync/domains/server/serverRuntime'),
      ]);
    const account = await captureLazyActionAccountContext(getActiveServerSnapshot().serverId);
    try {
      return await executeOriginalAccountMachineAction({ account, actionId: 'workflow.run.invocations.get',
        machineId, machineTarget: onMachine.externalActionTarget, requestId: randomUUID(), authority: 'present_user',
        actionCaller: { kind: 'host' }, input });
    } finally { account.dispose(); }
  };
  const requireComputerRecovery = async (input: { runId: string; invocationId: string }) => {
    const reply = await readComputerStep(input);
    if (!reply?.ok) throw new Error(`The computer refused the exact invocation read: ${JSON.stringify(reply)}`);
    const { invocation } = WorkflowInvocationGetResultV1Schema.parse(reply.result);
    const { recoveryAvailability, index, progress } = invocation;
    expect(recoveryAvailability, JSON.stringify({
      lifecycle: index.lifecycle, reason: progress.reason?.code, execution: progress.execution?.kind,
      activity: progress.uncertainPriorEffects?.activity, recoveryAvailability,
    })).toMatchObject({
      retry: { kind: 'available' }, continueFreshAgent: { kind: 'available' },
      restoreWorkspace: { kind: 'unavailable', reason: 'workspace_unavailable' },
    });
  };
  const word = `guest-exit-${randomUUID()}`;
  const retryWord = `guest-retry-${randomUUID()}`;
  const { exact, pid, sessionId, settledWait } = await guest.withPersonActionClient(async execute => {
    const connectedServices = mode === 'encrypted' ? (await connectAccount(guest)).choice : undefined;
    const { run } = WorkflowRunStartResultV1Schema.parse(await act(execute, 'workflow.run.start', {
      runId: randomUUID(), executionTarget: { kind: 'session' }, source: { kind: 'inline', definition: {
        version: 1, inputs: [], defaults: { agentTarget, permissionMode: 'read-only' }, blocks: [{
          kind: 'wait', id: 'expired', waitEndsAt: new Date(Date.now() - 60_000).toISOString(), document: document('Prior question'),
        }, {
          kind: 'step', id: 'exits', document: document(`${word} lsl 400 20 100 `), input: [],
          execution: { conversation: { kind: 'fresh' }, ...(connectedServices ? { connectedServices } : {}) }, result: { kind: 'text' },
        }],
      } },
    }));
    await waitForFakeClaudeUserText(agent.logPath, text => text.includes(word));
    const events = await readFakeClaudeLogEvents(agent.logPath);
    const input = events.find(event => event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(word));
    const pid = events.find(event => event.type === 'invocation' && event.invocationId === input?.invocationId)?.pid;
    if (typeof pid !== 'number') throw new Error('Missing fixture Agent process');
    const invocations = await loadInvocations(execute, run.id);
    const settledWait = invocations.find(row => row.progress.invocationPath.blockId === 'expired');
    if (!settledWait) throw new Error('Missing settled date in Run History');
    expect(settledWait).toMatchObject({ index: { lifecycle: 'skipped' }, progress: { reason: { code: 'wait_expired' } } });
    const held = invocations.find(row => row.progress.invocationPath.blockId === 'exits');
    if (!held) throw new Error('Missing running invocation');
    const exact = { runId: run.id, invocationId: held.index.id };
    const beforeExit = await readComputerStep(exact);
    if (!beforeExit?.ok) throw new Error(`The running step's direct read failed: ${JSON.stringify(beforeExit)}`);
    expect(WorkflowInvocationGetResultV1Schema.parse(beforeExit.result).invocation.index.id).toBe(exact.invocationId);
    const execution = held.progress.execution;
    if (execution?.kind !== 'session') throw new Error('Missing step Session');
    return { exact, pid, sessionId: execution.sessionId, settledWait };
  });
  for (const other of [owner, stranger]) {
    await other.withPersonActionClient(async () => {
      expect(await readComputerStep(exact)).toMatchObject({ ok: false });
    });
  }

  const hasLiveMarker = async () => {
    const parent = join(machine.homeDir, 'tmp');
    const directories = (await readdir(parent)).filter(name => /^daemon-sessions(?:\.|$)/u.test(name));
    for (const directory of directories) {
      const paths = await readdir(join(parent, directory));
      for (const path of paths.filter(name => name.endsWith('.json'))) {
        const marker = await readFile(join(parent, directory, path), 'utf8').catch(error => {
          if (error?.code === 'ENOENT') return null;
          throw error;
        });
        if (marker && JSON.parse(marker).happySessionId === sessionId) return true;
      }
    }
    return false;
  };
  if (mode === 'encrypted') expect(await hasLiveMarker()).toBe(true);
  await guest.withPersonActionClient(async execute => {
    process.kill(pid, 'SIGTERM');
    await waitFor(async () => (await loadRun(execute, exact.runId)).state === 'interrupted',
      { timeoutMs: 180_000, context: 'the Agent exit interrupts the Run' });
    if (mode === 'encrypted') {
      // The Claude process ended, but its Session host can still be open. Stop it through the same command a person uses.
      if (await hasLiveMarker()) await act(execute, 'session.stop', { sessionId });
      await waitFor(async () => !(await hasLiveMarker()),
        { timeoutMs: 180_000, context: 'the stopped step Session retires its live marker' });
      await requireComputerRecovery(exact);
      await machine.restart();
      expect((await loadRun(execute, exact.runId)).state).toBe('interrupted');
      expect(await hasLiveMarker()).toBe(false);
    }
    await requireComputerRecovery(exact);
    const interrupted = await loadRun(execute, exact.runId);
    await act(execute, 'workflow.run.invocations.retry', { runId: interrupted.id, expectedRevision: interrupted.revision,
      invocation: { recordId: exact.invocationId }, causalInvocationIds: [exact.invocationId], conversation: 'fresh_agent',
      input: { kind: 'replacement', value: { document: document(retryWord), input: [] } } });
    await waitFor(async () => (await loadRun(execute, exact.runId)).state === 'succeeded',
      { timeoutMs: 180_000, context: 'the retried Run succeeds' });
    const sent = await waitForFakeClaudeUserText(agent.logPath, text => text.includes(retryWord));
    const afterRetry = await loadInvocations(execute, exact.runId);
    const expiredWaits = afterRetry.filter(row => row.progress.invocationPath.blockId === 'expired');
    expect(expiredWaits.map(({ index, progress }) => ({ index, progress }))).toEqual([
      { index: settledWait.index, progress: settledWait.progress },
    ]);
    expect(JSON.stringify(afterRetry)).toContain(fakeClaudeEchoResponseText(sent));
    const retryInputs = (await readFakeClaudeLogEvents(agent.logPath)).filter(event =>
      event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(retryWord));
    expect(retryInputs).toHaveLength(1);
  });
});

it.each(modes)("runs a guest's Workflow on a computer shared with them, across a restart, and opens its Session in their App (%s)", async mode => {
  const { owner, guest, stranger } = people[mode];
  const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, `agent-${mode}`),
    captureEnvironmentKeys: ['ANTHROPIC_API_KEY'], logFullStdin: true, scenario: 'echo-user-text', keepLaunchConfigDir: true });
  // The sign-ins of whoever runs this test must not reach the fake Agent.
  const runnerSignIns = Object.fromEntries(Object.keys(process.env).filter(name => /^(?:ANTHROPIC|CLAUDE)/u.test(name)).map(name => [name, undefined]));
  const machine = await fixture.enrollDaemon(owner, { env: { ...runnerSignIns, ...FEATURES, HAPPIER_CLAUDE_PATH: agent.executablePath } });
  await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'full',
    principal: { kind: 'account', accountId: accountIdOf(guest) } });
  if (mode === 'encrypted') expect(await accept(owner, 'machines.access.prepareKeys', machine.target)).toEqual({ kind: 'prepared' });
  const taskTitle = `Guest Task ${randomUUID()}`;
  const createGuestTaskSubject = async () => {
    const task = InternalTaskMutationOutputSchema.parse(await accept(guest, 'tasks.internal.create', {
      fields: { title: taskTitle },
    }));
    if (task.status !== 'applied') throw new Error(`Guest Task creation: ${task.status}`);
    const taskInstance = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance;
    return { entryRef: { source: taskInstance.source, ...internalTaskLocalRefV1(task.todo.id, accountIdOf(guest)) },
      sourceInstanceId: taskInstance.sourceInstanceId, sourceInstanceRowId: INTERNAL_TASK_SOURCE_RECORD_V1.rowId };
  };
  const subject = await createGuestTaskSubject();
  const taskAddress = { taskId: subject.entryRef.entryId, ownerAccountId: accountIdOf(guest) };
  // Everybody has accounts at the same AI service, and the guest has two, so a mix-up shows.
  const [guestAccount, otherGuestAccount, ownerAccount] = [await connectAccount(guest), await connectAccount(guest), await connectAccount(owner)];
  const { machineId } = machine.target;
  const onMachine = { executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir } } } as const;
  const words = { first: '', second: '', later: '', before: '', after: '', background: '', pool: '', none: '' };
  for (const name of Object.keys(words) as (keyof typeof words)[]) words[name] = `guest-${name}-${randomUUID()}`;
  const { first, second, later, before, after, background, pool, none } = words;
  const act = async (execute: Execute, actionId: ActionId, input: unknown) => {
    const settled = await execute(actionId, input, onMachine);
    if (!settled.ok) throw new Error(`${actionId} refused: ${JSON.stringify(settled)}`);
    return settled.result;
  };
  const startInput = (blocks: readonly unknown[]) => ({ runId: randomUUID(), executionTarget: { kind: 'session' }, source: { kind: 'inline',
    definition: { version: 1, inputs: [], defaults: { agentTarget, permissionMode: 'read-only' }, blocks } } });
  const invocations = async (execute: Execute, runId: string) =>
    WorkflowInvocationListResultV1Schema.parse(await act(execute, 'workflow.run.invocations.list', { runId, includeContent: true })).invocationDetails ?? [];
  const settle = async (execute: Execute, runId: string, condition: 'attention' | 'terminal') => {
    // An interrupted Run waits for its person and never ends this wait by itself.
    const observed = await act(execute, 'workflow.run.wait', { runId, timeoutSeconds: 180,
      conditions: condition === 'terminal' ? ['terminal', 'attention'] : [condition] });
    return { observed, detail: JSON.stringify(await invocations(execute, runId)) };
  };

  const step = (id: string, text: string, conversation: unknown, connectedServices?: unknown) => ({ kind: 'step', id, document: document(text), input: [],
    execution: { conversation, ...(connectedServices ? { connectedServices } : {}) }, result: { kind: 'text' } });
  const fresh = { kind: 'fresh' };
  const pause = { kind: 'wait', id: 'pause', document: document('Continue when you are ready') };
  const echoed = async (text: string) => fakeClaudeEchoResponseText(await waitForFakeClaudeUserText(agent.logPath, seen => seen.includes(text)));
  const sessionsOf = (detail: string) => [...new Set([...detail.matchAll(/"sessionId":"([^"]+)"/gu)].map(match => match[1]!))];
  const startToPause = async (execute: Execute, blocks: readonly unknown[], text: string, fromSubject?: typeof subject) => {
    const { run } = WorkflowRunStartResultV1Schema.parse(await act(execute, 'workflow.run.start', {
      ...startInput(blocks), ...(fromSubject ? { subject: fromSubject } : {}),
    }));
    const paused = await settle(execute, run.id, 'attention');
    expect(paused.observed, paused.detail).toMatchObject({ observation: 'needs_attention' });
    const gate = (await invocations(execute, run.id)).find(row => row.progress.invocationPath.blockId === 'pause');
    if (!gate) throw new Error(`The Workflow never reached its pause: ${paused.detail}`);
    expect(paused.detail).toContain(await echoed(text));
    return { runId: run.id, sessionIds: sessionsOf(paused.detail), finish: async (text: string) => {
      await act(execute, 'workflow.run.invocations.complete_review', { runId: run.id, invocation: { recordId: gate.index.id },
        expectedContentRevision: gate.index.contentRevision, mode: 'use_result' });
      const finished = await settle(execute, run.id, 'terminal');
      expect(finished.observed, finished.detail).toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
      expect(finished.detail).toContain(await echoed(text));
      return sessionsOf(finished.detail);
    } };
  };

  const { runId, sessionId } = await guest.withPersonActionClient(async execute => {
    const run = await startToPause(execute, [step('first', first, fresh, guestAccount.choice), pause,
      step('second', second, { kind: 'from_step', producer: { blockId: 'first', scope: { kind: 'current' } } })], first, subject);
    expect(run.sessionIds).toHaveLength(1);
    const sessionId = run.sessionIds[0]!;
    expect(storedSession(sessionId)).toEqual({ accountId: accountIdOf(guest), keyCopy: mode === 'encrypted' ? 2 : null });

    // The guest looks at the step's Session while the Run waits. Their App then takes over its folder and computer, and the computer goes on with the same Session.
    expect(JSON.stringify(await act(execute, 'session.transcript.get', { sessionId }))).toContain(first);
    expect(await echoed(first)).not.toContain(taskTitle);
    await waitFor(async () => JSON.stringify(await guest.readSessionMetadata(sessionId)).includes(machine.workspaceDir), { context: 'the App takes over the folder' });
    // The computer made this key and still has it, so it never counts as one the guest's Account made.
    if (mode === 'encrypted') expect(storedSession(sessionId).keyCopy).toBe(2);
    expect(await run.finish(second)).toEqual([sessionId]);
    return { runId: run.runId, sessionId };
  });

  // Each later part runs even when an earlier one failed, and the end names every part that did.
  const failed: Error[] = [];
  const part = async (name: string, run: () => Promise<void>) => {
    try { await run(); } catch (error) { failed.push(new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error })); }
  };

  if (mode === 'plain') await part('the guest can Continue a Workflow Session', async () => {
    await guest.withPersonActionClient(async execute => {
      const { run } = WorkflowRunStartResultV1Schema.parse(await act(execute, 'workflow.run.start', startInput([{
        ...step('recoverable', 'Give a structured answer', fresh, guestAccount.choice),
        result: { kind: 'json', schema: { type: 'object', additionalProperties: false,
          required: ['answer'], properties: { answer: { type: 'string' } } } },
      }])));
      await waitFor(async () => WorkflowRunGetResultV1Schema.parse(
        await act(execute, 'workflow.run.get', { runId: run.id })).run.state === 'interrupted',
      { timeoutMs: 180_000, intervalMs: 1_000, failFast: true, context: 'the Run is interrupted' });
      const held = (await invocations(execute, run.id)).find(row => row.progress.invocationPath.blockId === 'recoverable');
      expect(held).toMatchObject({ progress: { execution: { kind: 'session' }, reason: { code: 'invalid_result_contract' } } });
      if (!held) throw new Error('Missing recoverable guest invocation');
      const { invocation } = WorkflowInvocationGetResultV1Schema.parse(await act(execute, 'workflow.run.invocations.get', {
        runId: run.id, invocationId: held.index.id,
      }));
      expect(invocation.recoveryAvailability?.continueSameConversation).toEqual({ kind: 'available' });
    });
  });

  await part('the App opens the Session again', async () => {
    // A new App opens the step's Session, with its folder and computer, and goes on talking to it.
    await guest.withPersonActionClient(async execute => {
      const transcript = JSON.stringify(await act(execute, 'session.transcript.get', { sessionId }));
      for (const message of [first, second]) expect(transcript).toContain(message);
      // Sent as the App does: to the Session, not to a computer.
      const sent = await execute('session.message.send', { sessionId, message: later, reply: 'none' });
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
      await echoed(later);
    });
    expect(JSON.stringify(await guest.readSessionMetadata(sessionId))).toContain(machine.workspaceDir);
  });

  await part('stopping a step', async () => {
    // Stopping a step that is still working.
    await guest.withPersonActionClient(async execute => {
      const long = `guest-long-${randomUUID()}`;
      const { run } = WorkflowRunStartResultV1Schema.parse(await act(execute, 'workflow.run.start', startInput([step('long', `${long} lsl 400 20 100 `, fresh, guestAccount.choice)])));
      await waitForFakeClaudeUserText(agent.logPath, text => text.includes(long));
      const current = WorkflowRunGetResultV1Schema.parse(await act(execute, 'workflow.run.get', { runId: run.id }));
      await act(execute, 'workflow.run.cancel', { runId: run.id, expectedRevision: current.run.revision });
      const cancelled = await settle(execute, run.id, 'terminal');
      expect(cancelled.observed, cancelled.detail).toMatchObject({ observation: 'terminal', run: { state: 'cancelled' } });
    });
  });

  await part('a step without an account to use', async () => {
    // This Pool has no account to use, and a step may name none. It stops, and no Agent starts on somebody else's sign-in in its place.
    if (mode === 'encrypted') await guest.withPersonActionClient(async execute => {
      for (const [blocked, reason] of [[step('pool', pool, fresh, onAccount({ selection: 'group', groupId: 'pool' })), 'connected_account_not_lendable'],
        [step('none', none, fresh), 'requester_agent_credential_required']] as const) {
        const { run } = WorkflowRunStartResultV1Schema.parse(await act(execute, 'workflow.run.start', startInput([blocked])));
        const stopped = await settle(execute, run.id, 'terminal');
        expect(stopped.observed, stopped.detail).not.toMatchObject({ run: { state: 'succeeded' } });
        expect(stopped.detail).toContain(reason);
      }
    });
  });

  await part('a restart half way', async () => {
    // The computer restarts with a Run half done. It still holds what the guest's device gave this Run, with the account its last step uses.
    await guest.withPersonActionClient(async execute => {
      const run = await startToPause(execute, [step('before', before, fresh, guestAccount.choice), pause, step('after', after, fresh, otherGuestAccount.choice)], before, subject);
      await machine.restart();
      const reopened = WorkflowRunGetResultV1Schema.parse(await act(execute, 'workflow.run.get', { runId: run.runId }));
      const acceptedContext = reopened.acceptedContext;
      expect(acceptedContext?.machineId != null ? acceptedContext.subject : undefined).toEqual(subject.entryRef);
      const sessionIds = await run.finish(after);
      expect(sessionIds).toHaveLength(2);
      for (const id of sessionIds) expect(storedSession(id).accountId).toBe(accountIdOf(guest));
      expect(JSON.stringify(await Promise.all(sessionIds.map(async id => await act(execute, 'session.transcript.get', { sessionId: id }))))).toContain(after);
    });
    expect(await accept(guest, 'tasks.internal.read', taskAddress)).toMatchObject({ status: 'applied', todo: { title: taskTitle } });
  });

  await part('a background Agent across a restart', async () => {
    // A background Agent's answer waits for the guest while the computer restarts. The same conversation then writes a new one.
    await guest.withPersonActionClient(async execute => {
      const input = startInput([{ ...step('background', background, fresh), pauseForReview: true,
        execution: { roleId: 'helper', ...(mode === 'encrypted' ? { connectedServices: guestAccount.choice } : {}) } }]);
      const start = { ...input, source: { ...input.source, definition: { ...input.source.definition, roles: [{ roleId: 'helper', name: 'Helper',
        instructions: [], engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) }, runsAs: { kind: 'background_run', intent: 'task' } }] } } };
      const { run } = WorkflowRunStartResultV1Schema.parse(await act(execute, 'workflow.run.start', start));
      const waiting = await settle(execute, run.id, 'attention');
      expect(waiting.observed, waiting.detail).toMatchObject({ observation: 'needs_attention' });
      const [reviewed] = (await invocations(execute, run.id)).filter(row => row.progress.invocationPath.blockId === 'background');
      expect(reviewed?.index.lifecycle, waiting.detail).toBe('waiting_for_review');
      expect(reviewed!.progress.execution, waiting.detail).toMatchObject({ kind: 'detached_run' });
      await machine.restart();
      await act(execute, 'workflow.run.invocations.complete_review', { runId: run.id, invocation: { recordId: reviewed!.index.id },
        expectedContentRevision: reviewed!.index.contentRevision, mode: 'generate' });
      await waitFor(async () => {
        const again = (await invocations(execute, run.id)).find(row => row.progress.invocationPath.blockId === 'background' && row.index.attempt === '1');
        return again !== undefined && ['completed', 'waiting_for_review', 'failed'].includes(again.index.lifecycle);
      }, { timeoutMs: 60_000, context: 'the background Agent answers again' });
      const finished = await settle(execute, run.id, 'terminal');
      expect(finished.observed, finished.detail).toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
    });
  });

  await part('other people', async () => {
    // The computer's owner and somebody who wasn't chosen see neither the Run nor its Session.
    for (const person of [owner, stranger]) {
      expect(await person.executeAsPerson('workflow.run.get', { runId }, onMachine)).toMatchObject({ ok: false });
      expect(await person.executeAsPerson('session.transcript.get', { sessionId })).toMatchObject({ ok: false });
      expect(await accept(person, 'tasks.internal.read', taskAddress)).toMatchObject({ status: 'refused' });
    }
    expect(await stranger.executeAsPerson('workflow.run.start', {
      ...startInput([{ kind: 'step', id: 'stranger', document: document('No access'), input: [], result: { kind: 'text' } }]),
      subject,
    }, onMachine)).toMatchObject({ ok: false });
  });

  await part('a deleted Task cannot start another Workflow', async () => {
    expect(await accept(guest, 'tasks.internal.delete', taskAddress)).toMatchObject({ status: 'deleted' });
    expect(await guest.executeAsPerson('workflow.run.start', {
      ...startInput([step('deleted', 'Open deleted Task', fresh, guestAccount.choice)]), subject,
    }, onMachine)).toMatchObject({ ok: false, errorCode: 'source_unavailable' });
  });

  await part('accounts and keys', async () => {
    const deliveries = (await readFakeClaudeLogEvents(agent.logPath)).filter(event => event.type === 'sdk_stdin');
    for (const message of [first, second, later, before, after]) expect(deliveries.filter(event => String(event.userText).includes(message))).toHaveLength(1);

    expect(deliveries.filter(event => [pool, none].some(text => String(event.userText).includes(text)))).toEqual([]);

    // Each step has the account it names. Nothing runs on the account of the computer's owner, and no log holds a key.
    const agentKeys = new Map((await readFakeClaudeLogEvents(agent.logPath)).filter(event => event.type === 'invocation')
      .map(event => [event.invocationId, event.environmentAttestation]));
    const keyFor = (text: string) => agentKeys.get(deliveries.find(event => String(event.userText).includes(text))!.invocationId);
    expect(keyFor(after)).toMatchObject({ ANTHROPIC_API_KEY: { sha256: sha256(otherGuestAccount.key) } });
    // The guest's own device named the background Agent's account as well.
    for (const text of [first, before, ...(mode === 'encrypted' ? [background] : [])]) expect(keyFor(text)).toMatchObject({ ANTHROPIC_API_KEY: { sha256: sha256(guestAccount.key) } });
    expect(JSON.stringify([...agentKeys.values()])).not.toContain(sha256(ownerAccount.key));
    expect((await filesContaining(machine.homeDir, [guestAccount.key, otherGuestAccount.key, ownerAccount.key])).filter(path => path.endsWith('.log'))).toEqual([]);
  });

  await part('no Account key on the computer', async () => {
    // Neither the guest's recovery key nor their Account key ever reached the computer.
    if (mode === 'encrypted') {
      const secrets = [guest.auth.accountSigningSeed, deriveAccountContentRootV2(guest.auth.accountSigningSeed)]
        .flatMap(secret => (['base64', 'base64url', 'hex'] as const).map(encoding => Buffer.from(secret).toString(encoding)));
      expect(await filesContaining(machine.homeDir, secrets)).toEqual([]);
    }
  });
  if (failed.length > 0) throw new AggregateError(failed, failed.map(error => error.message).join('\n'));
});

/** An encrypted guest with two AI accounts, one of them their default, and a computer of somebody else who has an account at the same service. */
async function guestSchedules(label: string, mode: Mode = 'encrypted', accessClass: 'full' | 'restricted' = 'full') {
  const { owner, guest } = people[mode];
  const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, `agent-${label}`),
    captureEnvironmentKeys: ['ANTHROPIC_API_KEY'], logFullStdin: true, scenario: 'echo-user-text', keepLaunchConfigDir: true });
  // The sign-ins of whoever runs this test must not reach the fake Agent.
  const runnerSignIns = Object.fromEntries(Object.keys(process.env).filter(name => /^(?:ANTHROPIC|CLAUDE)/u.test(name)).map(name => [name, undefined]));
  // The custodian's recovery device signs the installation used for scoped encrypted Session births.
  const pairingOwner = mode === 'encrypted' && accessClass === 'restricted'
    ? { ...owner, uiCredentials: buildTestAccountCliAuthCredentials({ auth: owner.auth, mode: 'legacy' }) }
    : owner;
  const machine = await fixture.enrollDaemon(pairingOwner, { env: { ...runnerSignIns, ...FEATURES, HAPPIER_CLAUDE_PATH: agent.executablePath,
    ...(accessClass === 'restricted' ? { HAPPIER_LOG_LEVEL: 'debug' } : {}) } });
  await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass,
    principal: { kind: 'account', accountId: accountIdOf(guest) } });
  if (mode === 'encrypted') expect(await accept(owner, 'machines.access.prepareKeys', machine.target)).toEqual({ kind: 'prepared' });
  const { machineId } = machine.target;
  const onMachine = { executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir } } } as const;
  const act = async (execute: Execute, actionId: ActionId, input: unknown) => {
    const settled = await execute(actionId, input, onMachine);
    if (!settled.ok) throw new Error(`${actionId} refused: ${JSON.stringify(settled)}`);
    return settled.result;
  };
  // The guest names one account in a step and has another as their default. The computer's owner has a default at the same AI service.
  const [namedAccount, defaultAccount, ownerAccount] = [await connectAccount(guest), await connectAccount(guest), await connectAccount(owner)];
  for (const [person, { ref }] of [[guest, defaultAccount], [owner, ownerAccount]] as const) {
    await accept(person, 'connectedServices.accounts.default.set', { account: ref, agentId: 'claude', makeDefault: true, machineId });
  }
  const step = (id: string, text: string, connectedServices?: unknown) => ({ kind: 'step', id, document: document(text), input: [],
    execution: { conversation: { kind: 'fresh' }, ...(connectedServices ? { connectedServices } : {}) }, result: { kind: 'text' } });
  /** What the Agent was asked for this step at each start, in order, and the key it was signed in with. */
  const askedFor = async (text: string) => {
    const events = await readFakeClaudeLogEvents(agent.logPath);
    return events.filter(event => event.type === 'sdk_stdin' && String(event.userText).includes(text)).map(event => ({ prompt: String(event.userText),
      environment: events.find(launch => launch.type === 'invocation' && launch.invocationId === event.invocationId)?.environmentAttestation }));
  };
  const keysOf = async (text: string) => (await askedFor(text)).map(({ environment }) => environment);
  const signedInWith = (...accounts: readonly Readonly<{ key: string }>[]) => accounts.map(({ key }) =>
    expect.objectContaining({ ANTHROPIC_API_KEY: expect.objectContaining({ sha256: sha256(key) }) }));
  // Once a year, so only the test makes it due.
  const schedule = async (execute: Execute, blocks: readonly unknown[]) => {
    const saved = WorkflowTriggerWriteResultV1Schema.parse(await act(execute, 'workflow.trigger.add', {
      project: { machineId, directory: machine.workspaceDir },
      target: { kind: 'inline', definition: { version: 1, inputs: [], defaults: { agentTarget, permissionMode: 'read-only' }, blocks } },
      trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'cron', scheduleExpr: '0 0 1 1 *', everyMs: null, timezone: 'UTC' } } }));
    if (!saved.triggerId) throw new Error('The saved schedule has no identity');
    return { triggerId: saved.triggerId, automationId: saved.set.automationId, revision: saved.set.revision };
  };
  const ownStep = { kind: 'wait', id: 'own', document: document("The owner's own step") };
  const database = new DatabaseSync(join(fixture.server.dataDir, 'happier-server-light.sqlite'));
  database.exec('PRAGMA busy_timeout = 30000');
  /** Makes the schedules due and wakes the Home, which reads its schedules again whenever somebody saves one. */
  const makeDue = async (...triggerIds: readonly string[]) => {
    const due = Date.now() - 60_000;
    triggerIds.forEach((id, index) => {
      expect(database.prepare('UPDATE "AutomationTrigger" SET "nextRunAt" = ? WHERE "id" = ?').run(due + index, id).changes).toBe(1);
    });
    return await owner.withPersonActionClient(async execute => await schedule(execute, [ownStep]));
  };
  const stillDue = (triggerId: string) => {
    const next = database.prepare('SELECT "nextRunAt" AS next FROM "AutomationTrigger" WHERE "id" = ?').get(triggerId)?.next;
    return typeof next === 'number' && next < Date.now();
  };
  const keys = [namedAccount, defaultAccount, ownerAccount].map(({ key }) => key);
  return { guest, agent, machine, act, namedAccount, defaultAccount, keys, step, askedFor, keysOf, signedInWith, schedule, database, makeDue, stillDue };
}

it.each(modes)('runs a kept guest schedule on a Restricted computer and reopens its accepted Run (%s)', async mode => {
  const { owner } = people[mode];
  const { guest, machine, act, namedAccount, keys, step, keysOf, signedInWith, schedule, database, makeDue } =
    await guestSchedules(`restricted-schedule-${mode}`, mode, 'restricted');
  const prompt = `restricted-schedule-session-${randomUUID()}`;
  const title = `restricted-schedule-action-${randomUUID()}`;
  const expectSavedSignIn = async () => {
    const attestations = await keysOf(prompt);
    expect(attestations.length).toBe(1);
    expect(signedInWith(namedAccount)[0]!.asymmetricMatch(attestations[0])).toBe(true);
  };
  try {
    const saved = await guest.withPersonActionClient(execute => schedule(execute, [
      step('ask', prompt, namedAccount.choice),
      { kind: 'wait', id: 'pause', document: document('Continue after the installed computer restarts') },
      { kind: 'action', id: 'start', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, input: {
        title: { kind: 'literal', value: title },
        executionTarget: { kind: 'literal', value: machine.target },
        agentTarget: { kind: 'literal', value: agentTarget },
        directory: { kind: 'literal', value: { kind: 'path', path: machine.workspaceDir } },
        connectedServices: { kind: 'literal', value: namedAccount.choice },
      } },
    ]));
    await machine.restart();
    await makeDue(saved.triggerId);

    const runId = await guest.withPersonActionClient(async execute => {
      const runs = async () => WorkflowRunListResultV1Schema.parse(await act(execute, 'workflow.run.list', {
        automationId: saved.automationId,
      })).runs;
      // The Project list can place a Run only after the computer opens and accepts its snapshot.
      const accountAction = async (actionId: ActionId, input: unknown) => {
        const settled = await execute(actionId, input);
        if (!settled.ok) throw new Error(`${actionId} refused: ${settled.errorCode}`);
        return settled.result;
      };
      let runId: string | undefined;
      await waitFor(async () => {
        const page = await accountAction('workflow.run.list', { automationId: saved.automationId });
        runId = WorkflowRunListResultV1Schema.parse(page).runs[0]?.id;
        return runId !== undefined;
      }, { timeoutMs: 60_000, intervalMs: 1_000, failFast: true, context: 'the kept schedule starts' });
      if (!runId) throw new Error('The kept schedule did not start');
      const wait = (conditions: readonly string[]) => accountAction('workflow.run.wait', { runId, conditions, timeoutSeconds: 180 });
      const details = async () => WorkflowInvocationListResultV1Schema.parse(
        await act(execute, 'workflow.run.invocations.list', { runId, includeContent: true })).invocationDetails ?? [];
      const paused = await wait(['attention', 'terminal']);
      const invocations = await details();
      const gate = invocations.find(row => row.progress.invocationPath.blockId === 'pause');
      const failures = invocations.flatMap(({ progress }) => progress.reason
        ? [{ blockId: progress.invocationPath.blockId, code: progress.reason.code,
          phase: progress.reason.failureCause?.phase, errorCode: progress.reason.failureCause?.errorCode }] : []);
      expect(paused, JSON.stringify(failures)).toMatchObject({ observation: 'needs_attention' });
      if (!gate) throw new Error(`The kept schedule did not reach its wait step: ${JSON.stringify(failures)}`);
      await expectSavedSignIn();

      const keyRows = database.prepare('SELECT recipientAccountId, hex(encryptedDataKey) AS envelope FROM WorkflowRunDataKeyEnvelope WHERE runId = ?');
      const keysBefore = keyRows.all(runId);
      expect(keysBefore.map(row => ({ recipientAccountId: row.recipientAccountId, hasEnvelope: typeof row.envelope === 'string' })))
        .toEqual(mode === 'plain' ? [] : [{ recipientAccountId: accountIdOf(guest), hasEnvelope: true }]);
      await machine.restart();
      await act(execute, 'workflow.run.invocations.complete_review', { runId, invocation: { recordId: gate.index.id },
        expectedContentRevision: gate.index.contentRevision, mode: 'use_result' });
      const finished = await wait(['terminal', 'attention']);
      const action = (await details()).find(row => row.progress.invocationPath.blockId === 'start');
      const reason = action?.progress.reason;
      expect(finished, JSON.stringify({ code: reason?.code, phase: reason?.failureCause?.phase,
        errorCode: reason?.failureCause?.errorCode })).toMatchObject({
        observation: 'terminal', run: { id: runId, state: 'succeeded' },
      });
      expect(action?.index).toMatchObject({ lifecycle: 'completed' });
      expect((await runs()).map(row => row.id)).toEqual([runId]);
      expect(JSON.stringify(keyRows.all(runId)) === JSON.stringify(keysBefore)).toBe(true);
      await expectSavedSignIn();
      return runId;
    }).catch(async error => {
      const automation = database.prepare(`SELECT a.enabled, a.deletedAt, a.lastRunAt, a.templateVersion,
        t.kind AS triggerKind, t.enabled AS triggerEnabled, t.nextRunAt, t.scheduledAt,
        json_extract(a.armedWorkflowGrant, '$.issuerMode') AS grantKind,
        (SELECT r.errorCode FROM AutomationRun r WHERE r.automationId = a.id ORDER BY r.createdAt DESC LIMIT 1) AS lastErrorCode
        FROM Automation a LEFT JOIN AutomationTrigger t ON t.id = ? WHERE a.id = ?`).get(saved.triggerId, saved.automationId);
      const assignments = database.prepare(`SELECT machineId, enabled, priority FROM AutomationAssignment
        WHERE automationId = ?`).all(saved.automationId);
      const runs = database.prepare(`SELECT id, state, workflowCustodyState, dueAt, claimedAt, claimedByMachineId,
        (claimedByWorkerId IS NOT NULL) AS hasWorker, attempt, errorCode FROM AutomationRun
        WHERE automationId = ? ORDER BY createdAt`).all(saved.automationId);
      const refusals = database.prepare(`SELECT disposition, reasonCode FROM AutomationTriggerDisposition
        WHERE automationId = ? ORDER BY observedAt`).all(saved.automationId);
      console.info('5B HOME', JSON.stringify({ mode, now: Date.now(), automation, assignments, runs, refusals }));
      try {
        await guest.withPersonActionClient(async execute => {
          const input = { automationId: saved.automationId };
          const project = { machineId: machine.target.machineId, directory: machine.workspaceDir };
          const account = await execute('workflow.run.list', input);
          const scoped = await execute('workflow.run.list', input, { executionRunTargetMachineId: project.machineId,
            externalActionTarget: { kind: 'machine', machineId: project.machineId, project } });
          for (const [view, outcome] of [['account', account], ['project', scoped]] as const) {
            const status = outcome.ok ? WorkflowRunListResultV1Schema.safeParse(outcome.result).data?.runs.map(
              ({ id, state, attempt, errorCode }) => ({ id, state, attempt, errorCode })) : { errorCode: outcome.errorCode };
            console.info('5B LIST', JSON.stringify({ mode, view, status }));
          }
        });
      } catch { console.info('5B LIST', JSON.stringify({ mode, error: 'diagnostic_unavailable' })); }
      const logPaths = [machine.daemon.state.daemonLogPath, machine.daemon.proc.stdoutPath, machine.daemon.proc.stderrPath];
      const topics = /automation|claim|kept|grant|workflow|Scoped Session launch refused/giu;
      const lines = (await Promise.all(logPaths.map(path => path ? readFile(path, 'utf8').catch(() => '') : '')))
        .flatMap((log, source) => log.split(/\r?\n/u).filter(line => /automation|claim|kept|grant|workflow|Scoped Session launch refused/iu.test(line)).map(line => ({ line, source })))
        .slice(-60);
      for (const { line, source } of lines) {
        const labels = [...new Set((line.match(topics) ?? []).map(topic => topic.toLowerCase()))];
        const marker = /\[(?:AUTOMATION(?: WORKER)?|WORKFLOW|DAEMON RUN)\]/iu.exec(line)?.[0];
        const event = /workflow_run_phase|workflow_conversation_refused|target_unavailable|automation_rearm_required|automation_start_unavailable|automation_claim_failed|machine_access_unavailable|content_unavailable|connected_account_missing|requesting_claim|claiming|claimed|paused|settled|Failed to claim|Failed to start|The Home kept the Run|The Run's start failed on this computer|This computer refused the Run's start|The Run's start broke off on this computer|Trigger admission refused before initialization|A Run could not start|Automation Run execution failed before a proven terminal outcome|invalid_input|credential_scope_denied|permission_denied|run_access_denied|server_unreachable|workflow_storage_response_invalid/giu;
        const signals = [...new Set(line.match(event) ?? [])];
        const http = /\b(?:HTTP|status[=:])\s*(400|401|403|404|409|429|500|502|503)\b/u.exec(line)?.[1];
        const stage = /["']?(?:stage|phase)["']?\s*:\s*["'](claim|definition_payload|source|materialization_host|materialization|run_key|home_admission|coordinator_dispatch|session_spawn_start|machine_start_capacity|start_authorization|home_authorization|secret_selection|connected_service_selection|team_selection|birth|grants(?:\.(?:read|installation|connected_account_missing))?|attach\.(?:snapshot|socket_proof|detail_proof))["']/u.exec(line)?.[1];
        const operation = /["']?operation["']?\s*:\s*["'](accepted-snapshot\.resolve|invocations\.record_admission|invocations\.read_admission|run-key\.census|initialize|get)["']/u.exec(line)?.[1];
        const fault = /["']?errorName["']?\s*:\s*["'](AxiosError|TypeError|ZodError|ReferenceError|SyntaxError|WorkflowInputResolutionError)["']/u.exec(line)?.[1];
        const status = /["']?httpStatus["']?\s*:\s*(400|401|403|404|409|429|500|502|503)\b/u.exec(line)?.[1];
        const grantRefusal = /["']?grantRefusal["']?\s*:\s*["'](target_unavailable|credential_scope_denied|permission_denied|session_not_found|invalid_token|stale_request|not_found)["']/u.exec(line)?.[1];
        console.info('5B DAEMON', JSON.stringify({ mode, source, marker, labels, signals, http: http ?? status, stage, operation, fault, grantRefusal }));
      }
      throw error;
    });
    // Each App client owns the active sync connection; sign in as the other Account after the guest disconnects.
    expect(await owner.executeAsPerson('workflow.run.get', { runId })).toMatchObject({ ok: false });
    expect((await filesContaining(machine.homeDir, keys)).filter(path => path.endsWith('.log'))).toEqual([]);
  } finally { database.close(); }
}, 600_000);

it("runs an encrypted guest's schedule with their own Agent and its saved key on somebody else's computer, also after both changed", async () => {
  const { owner, guest } = people.encrypted;
  const own = await createOwnAcpAgent(join(testDir, 'own-agent'));
  const machine = await fixture.enrollDaemon(owner, { env: FEATURES });
  await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'full',
    principal: { kind: 'account', accountId: accountIdOf(guest) } });
  expect(await accept(owner, 'machines.access.prepareKeys', machine.target)).toEqual({ kind: 'prepared' });
  const { machineId } = machine.target;
  const project = { machineId, directory: machine.workspaceDir };
  const onMachine = { executionRunTargetMachineId: machineId, externalActionTarget: { kind: 'machine', machineId, project } } as const;
  const act = async (execute: Execute, actionId: ActionId, input: unknown) => {
    const settled = await execute(actionId, input, onMachine);
    if (!settled.ok) throw new Error(`${actionId} refused: ${JSON.stringify(settled)}`);
    return settled.result;
  };
  /** The guest's Agent gets a key that they save. The owner has an Agent of the same name with another key. */
  const giveKey = async () => {
    const [resourceId, value] = [randomUUID(), `guest-key-${randomUUID()}`];
    SharedSavedSecretMutationOutputV1Schema.parse(await accept(guest, 'secrets.shared.create', await prepareSavedSecretResourceCreateForOperation({
      credentials: guest.credentials, accountId: accountIdOf(guest), accountMode: 'e2ee', resourceId, displayName: 'Own Agent', kind: 'token', value,
      serverHttpBaseUrl: fixture.server.baseUrl })));
    await guest.withPersonActionClient(async execute => { await act(execute, 'agents.acp.backends.upsert',
      own.backend('guest', { t: 'savedSecret', secretId: formatSharedSavedSecretRefV1(resourceId) })); });
    return value;
  };
  await accept(owner, 'agents.acp.backends.upsert', own.backend('owner', { t: 'literal', v: `owner-key-${randomUUID()}` }));
  const first = await giveKey();
  // Once a year, so only the test makes it due.
  const add = async (execute: Execute, blocks: readonly unknown[]) => WorkflowTriggerWriteResultV1Schema.parse(await act(execute, 'workflow.trigger.add', {
    project, target: { kind: 'inline', definition: { version: 1, inputs: [], defaults: { agentTarget: own.target, permissionMode: 'read-only' }, blocks } },
    trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'cron', scheduleExpr: '0 0 1 1 *', everyMs: null, timezone: 'UTC' } } }));
  const { triggerId, set: { automationId } } = await guest.withPersonActionClient(async execute => await add(execute, [{ kind: 'step', id: 'own', document: document('Do one thing.'),
    input: [], execution: { conversation: { kind: 'fresh' } }, result: { kind: 'text' } }]));
  if (!triggerId) throw new Error('The saved schedule has no identity');
  const database = new DatabaseSync(join(fixture.server.dataDir, 'happier-server-light.sqlite'));
  database.exec('PRAGMA busy_timeout = 30000');
  try {
    const dueStarts = async () => AutomationV3RunListResponseSchema.parse((await fetchJson<unknown>(`${fixture.server.baseUrl}/v3/automations/${automationId}/runs`,
      { headers: { Authorization: `Bearer ${guest.credentials.token}` } })).data).runs;
    const startsWith = async (...keys: readonly string[]) => {
      expect(database.prepare('UPDATE "AutomationTrigger" SET "nextRunAt" = ? WHERE "id" = ?').run(Date.now() - 60_000, triggerId).changes).toBe(1);
      // A save wakes the Home, which then starts what is due.
      await owner.withPersonActionClient(async execute => { await add(execute, [{ kind: 'wait', id: 'pause', document: document('Wait') }]); });
      await guest.withPersonActionClient(async execute => {
        const runs = async () => WorkflowRunListResultV1Schema.parse(await act(execute, 'workflow.run.list', { automationId })).runs;
        await waitFor(async () => (await runs()).filter(run => run.state === 'succeeded').length === keys.length,
          { timeoutMs: 180_000, intervalMs: 1_000, failFast: true, context: `start ${keys.length} ends` })
          .catch(async cause => { throw new Error(`Start ${keys.length}: ${JSON.stringify({ runs: await runs(), due: (await dueStarts()).map(({ state, errorCode }) => [state, errorCode]) })}`, { cause }); });
      });
      expect(await own.starts()).toEqual(keys.map(key => `guest ${key}`));
    };
    await startsWith(first);
    // The computer restarts, and the guest gives the Agent another key. Their App saves the schedule again when it opens.
    await machine.restart();
    const second = await giveKey();
    await guest.withPersonActionClient(async execute => {
      const agents = async () => {
        const { sets } = WorkflowTriggerListResultV1Schema.parse(await act(execute, 'workflow.trigger.list', { scope: 'account_all' }));
        return JSON.stringify(sets.find(set => set.automationId === automationId)?.context?.armedWorkflow?.ownAgents);
      };
      const before = await agents();
      const stop = await observeUiAccountsKeptElsewhere();
      try {
        await waitFor(async () => await agents() !== before, { timeoutMs: 60_000, intervalMs: 1_000, failFast: true, context: 'the App saves the schedule again' });
      } finally { stop(); }
    });
    await startsWith(first, second);
    expect(await filesContaining(machine.homeDir, [first, second])).toEqual([]);
  } finally { database.close(); }
}, 900_000);

it("runs an encrypted guest's schedule with a shared Preset on its owner's Full computer", async () => {
  const { owner, guest } = people.encrypted;
  const agent = await createOwnAcpAgent(join(testDir, 'shared-preset-agent'));
  const definitionId = 'shared-preset-agent';
  const agentTarget = { ...agent.target, definitionId };
  const backend = (whose: string) => {
    const row = agent.backend(whose, { t: 'literal', v: 'fixture' });
    return { backend: { ...row.backend, id: definitionId, name: definitionId } };
  };
  const machine = await fixture.enrollDaemon(owner, { env: FEATURES });
  await setUsername(fixture.server.baseUrl, owner.credentials.token, 'schedule_preset_owner');
  await setUsername(fixture.server.baseUrl, guest.credentials.token, 'schedule_preset_guest');
  await addFriend(fixture.server.baseUrl, owner.credentials.token, accountIdOf(guest));
  await addFriend(fixture.server.baseUrl, guest.credentials.token, accountIdOf(owner));
  const principal = { kind: 'account', accountId: accountIdOf(guest) } as const;
  await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'full', principal });
  expect(await accept(owner, 'machines.access.prepareKeys', machine.target)).toEqual({ kind: 'prepared' });
  await accept(owner, 'agents.acp.backends.upsert', backend('owner'));
  const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: randomUUID(), name: 'Shared schedule Preset',
    preferredAgentTargetKey: buildBackendTargetKeyV2(agentTarget), createdAt: Date.now(), updatedAt: Date.now() });
  await accept(owner, 'launch_profiles.create', { profile, expectedRevision: 'absent' });
  const published = await owner.executeReviewed('launch_profiles.publish', { profileId: profile.id });
  if (!published.ok) throw new Error(`Preset publication refused: ${published.errorCode}`);
  const { artifactId } = LaunchProfileArtifactReferenceV1Schema.parse(published.result);
  const granted = await owner.executeReviewed('artifact.access.grants.set', { artifactId, principal, accessLevel: 'view' });
  if (!granted.ok) throw new Error(`Preset share refused: ${granted.errorCode}`);

  const { machineId } = machine.target;
  const project = { machineId, directory: machine.workspaceDir };
  const onMachine = { executionRunTargetMachineId: machineId, externalActionTarget: { kind: 'machine', machineId, project } } as const;
  const save = (execute: Execute, defaults: object, blocks: readonly unknown[]) => execute('workflow.trigger.add', {
    project, target: { kind: 'inline', definition: { version: 1, inputs: [], defaults, blocks } },
    trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'cron', scheduleExpr: '0 0 1 1 *', everyMs: null, timezone: 'UTC' } },
  }, onMachine);
  const defaults = { profileId: profile.id, permissionMode: 'read-only' };
  const blocks = [{ kind: 'step', id: 'guest-work', document: document('Do one thing.'), input: [],
    execution: { conversation: { kind: 'fresh' } }, result: { kind: 'text' } }];
  const refused = await guest.withPersonActionClient(execute => save(execute, defaults, blocks));
  expect(refused).toMatchObject({ ok: false, errorCode: 'target_unavailable', details: { reason: 'engine_unavailable' } });
  await guest.withPersonActionClient(async execute => {
    const registered = await execute('agents.acp.backends.upsert', backend('guest'), onMachine);
    expect(registered).toMatchObject({ ok: true });
  });
  const saved = await guest.withPersonActionClient(execute => save(execute, defaults, blocks));
  if (!saved.ok) throw new Error(`Schedule refused: ${JSON.stringify(saved)}`);
  const { triggerId, set } = WorkflowTriggerWriteResultV1Schema.parse(saved.result);
  if (!triggerId) throw new Error('The saved schedule has no identity');

  const database = new DatabaseSync(join(fixture.server.dataDir, 'happier-server-light.sqlite'));
  database.exec('PRAGMA busy_timeout = 30000');
  try {
    expect(database.prepare('UPDATE "AutomationTrigger" SET "nextRunAt" = ? WHERE "id" = ?').run(Date.now() - 60_000, triggerId).changes).toBe(1);
    // A real trigger mutation wakes the Home, which then finds the guest's schedule due.
    expect(await owner.withPersonActionClient(execute => save(execute, {}, [{ kind: 'wait', id: 'pause', document: document('Wait') }]))).toMatchObject({ ok: true });
    const header = { Authorization: `Bearer ${guest.credentials.token}` };
    const readRuns = async () => AutomationV3RunListResponseSchema.parse((await fetchJson<unknown>(
      `${fixture.server.baseUrl}/v3/automations/${set.automationId}/runs`, { headers: header })).data).runs;
    await waitFor(async () => (await readRuns()).some(run => run.state === 'succeeded' || run.state === 'failed'),
      { timeoutMs: 180_000, intervalMs: 1_000, failFast: true, context: 'the shared Preset occurrence settles' });
    const [run] = await readRuns();
    expect(run, (await inspectDaemonAdmission(machine.homeDir, run?.id)).join('\n')).toMatchObject({ state: 'succeeded' });
    expect(await agent.starts()).toEqual(['guest fixture']);
  } finally { database.close(); }
}, 900_000);

async function inspectDaemonAdmission(homeDir: string, runId: string | undefined) {
  if (!runId) return [];
  const files = await readdir(homeDir, { recursive: true, withFileTypes: true });
  const logs = files.filter(entry => entry.isFile() && entry.name.endsWith('.log'));
  const lines = await Promise.all(logs.map(async entry => (await readFile(join(entry.parentPath, entry.name), 'utf8'))
    .split('\n').filter(line => line.includes(runId) && (line.includes('Run could not start') || line.includes('Trigger admission refused')))));
  return lines.flat();
}

it("runs an encrypted guest's schedule on a computer shared with them, also after a restart, until they switch it off", async () => {
  const { guest, machine, act, namedAccount, defaultAccount, keys, step, askedFor, keysOf, signedInWith, schedule, database, makeDue, stillDue } =
    await guestSchedules('schedule');
  const words = `guest-scheduled-${randomUUID()}`;
  const tasks = { named: `guest-named-${randomUUID()}`, byDefault: `guest-default-${randomUUID()}` };
  const pause = { kind: 'wait', id: 'pause', document: document(words) };
  try {
    const runIds = async (execute: Execute, automationId: string) => WorkflowRunListResultV1Schema.parse(
      await act(execute, 'workflow.run.list', { automationId })).runs.map(run => run.id);

    const saved = await guest.withPersonActionClient(async execute => await schedule(execute,
      [step('named', tasks.named, namedAccount.choice), step('default', tasks.byDefault), pause]));
    /** The guest's App was closed when it started; they open it, go on and read the result. */
    const dueRun = async (earlier: readonly string[]) => {
      const ownerSchedule = await makeDue(saved.triggerId);
      const runId = await guest.withPersonActionClient(async execute => {
        let started: string | undefined;
        await waitFor(async () => {
          started = (await runIds(execute, saved.automationId)).find(id => !earlier.includes(id));
          return started !== undefined;
        }, { timeoutMs: 60_000, intervalMs: 1_000, failFast: true, context: 'the due start shows in the App' });
        const runId = started!;
        const invocations = async () => WorkflowInvocationListResultV1Schema.parse(
          await act(execute, 'workflow.run.invocations.list', { runId, includeContent: true })).invocationDetails ?? [];
        const settle = async (conditions: readonly string[]) => {
          const observed = await act(execute, 'workflow.run.wait', { runId, conditions, timeoutSeconds: 180 });
          return { observed, rows: await invocations() };
        };
        const paused = await settle(['attention', 'terminal']);
        expect(paused.observed, JSON.stringify(paused)).toMatchObject({ observation: 'needs_attention' });
        const gate = paused.rows.find(row => row.progress.invocationPath.blockId === 'pause');
        if (!gate) throw new Error(`The Workflow never reached its pause: ${JSON.stringify(paused)}`);
        for (const text of Object.values(tasks)) {
          const asked = await askedFor(text);
          expect(asked).toHaveLength(earlier.length + 1);
          expect(JSON.stringify(paused.rows)).toContain(fakeClaudeEchoResponseText(asked.at(-1)!.prompt));
        }
        await act(execute, 'workflow.run.invocations.complete_review', { runId, invocation: { recordId: gate.index.id },
          expectedContentRevision: gate.index.contentRevision, mode: 'use_result' });
        const finished = await settle(['terminal', 'attention']);
        expect(finished.observed, JSON.stringify(finished)).toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
        // The computer made this Run's key while the App was closed, and the App opens it.
        expect(JSON.stringify(WorkflowRunGetResultV1Schema.parse(await act(execute, 'workflow.run.get', { runId })).authoredDefinition)).toContain(words);
        return runId;
      });
      return { runId, ownerSchedule };
    };

    const first = await dueRun([]);
    expect(await keysOf(tasks.named)).toEqual(signedInWith(namedAccount));
    expect(await keysOf(tasks.byDefault)).toEqual(signedInWith(defaultAccount));
    await machine.restart();
    const second = await dueRun([first.runId]);
    expect(await keysOf(tasks.named)).toEqual(signedInWith(namedAccount, namedAccount));

    // The named account gets a new key while the guest's App is open. The App saves the schedule again by itself, and the next start uses that key.
    const savedSet = async (execute: Execute) => {
      const { sets } = WorkflowTriggerListResultV1Schema.parse(await act(execute, 'workflow.trigger.list', { scope: 'account_all' }));
      const set = sets.find(({ automationId }) => automationId === saved.automationId);
      if (!set) throw new Error('The schedule is gone');
      return set;
    };
    const renewedAccount = await guest.withPersonActionClient(async execute => {
      const stop = await observeUiAccountsKeptElsewhere();
      try {
        const replaced = await connectAccount(guest, namedAccount);
        let kept: unknown;
        await waitFor(async () => {
          const accounts = (await savedSet(execute)).context?.armedWorkflow?.accounts;
          kept = accounts;
          return accounts?.some(({ account, credentialRevision }) => account.accountId === replaced.ref.accountId
            && credentialRevision === replaced.credentialRevision) === true;
        }, { timeoutMs: 60_000, intervalMs: 1_000, failFast: true, context: 'the App saves the schedule again' })
          .catch(cause => { throw new Error(`The schedule keeps: ${JSON.stringify(kept)}`, { cause }); });
        return replaced;
      } finally { stop(); }
    });
    const third = await dueRun([first.runId, second.runId]);
    expect(await keysOf(tasks.named)).toEqual(signedInWith(namedAccount, namedAccount, renewedAccount));
    expect(await keysOf(tasks.byDefault)).toEqual(signedInWith(defaultAccount, defaultAccount, defaultAccount));

    await guest.withPersonActionClient(async execute => {
      await act(execute, 'workflow.trigger.update', { automationId: saved.automationId, triggerId: saved.triggerId,
        expectedRevision: (await savedSet(execute)).revision, patch: { enabled: false } });
    });
    // The same pass of the Home starts the owner's schedule, which is due a moment later, and leaves the guest's alone.
    await makeDue(saved.triggerId, third.ownerSchedule.triggerId);
    await waitFor(() => !stillDue(third.ownerSchedule.triggerId), { timeoutMs: 60_000, intervalMs: 1_000, context: "the owner's schedule started" });
    await guest.withPersonActionClient(async execute => {
      expect((await runIds(execute, saved.automationId)).sort()).toEqual([first.runId, second.runId, third.runId].sort());
    });
    // No log on the computer holds a key of either person.
    expect((await filesContaining(machine.homeDir, [...keys, renewedAccount.key]))
      .filter(path => path.endsWith('.log'))).toEqual([]);
  } finally { database.close(); }
});

const accountCliGuestJourneys = [
  { mode: 'plain', journey: 'workflow' }, { mode: 'encrypted', journey: 'workflow' }, { mode: 'plain', journey: 'review' },
] as const;
it.each(accountCliGuestJourneys)('starts and reopens a Full guest Workflow and Review ($mode, $journey)', async ({ mode, journey }) => {
  const { owner, guest, stranger } = people[mode];
  const { ExecutionRunStartResponseSchema } = await import('@happier-dev/protocol/execution/runs/responseSchemas');
  const { ReviewGetResponseV1Schema } = await import('@happier-dev/protocol/reviews/reviewListV1');
  const { ReviewRoundBindingV1Schema } = await import('@happier-dev/protocol/reviews/reviewRoundBindingV1');
  const fake = await createIsolatedFakeClaudeControlShim({
    testDir: join(testDir, `guest-account-cli-${mode}-${journey}`), scenario: 'echo-user-text',
    captureEnvironmentKeys: [], logFullStdin: true, keepLaunchConfigDir: true,
  });
  const machine = await fixture.enrollDaemon(owner, { env: { ...FEATURES, HAPPIER_CLAUDE_PATH: fake.executablePath } });
  const { initGitRepo } = await import('../../src/testkit/uiE2e/gitRepoFixtures');
  await initGitRepo({ repoDir: machine.workspaceDir });
  await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'full', principal: { kind: 'account', accountId: accountIdOf(guest) },
  });
  if (mode === 'encrypted') expect(await accept(owner, 'machines.access.prepareKeys', machine.target)).toEqual({ kind: 'prepared' });
  const { machineId } = machine.target;
  const onMachine = {
    executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir } },
  } as const;
  const cli = await guest.actionsFromAccountCli();
  const read = async (actionId: ActionId, input: unknown, placement?: typeof onMachine) => {
    const result = await cli.execute(actionId, input, placement);
    if (!result.ok) throw new Error(`${actionId} refused: ${JSON.stringify(result)}`);
    return result.result;
  };
  const connectedServices = mode === 'encrypted' ? (await connectAccount(guest)).choice : undefined;
  if (journey === 'workflow') {
    const marker = `account-cli-${randomUUID()}`;
    const runId = randomUUID();
    const workflow = await cli.execute('workflow.run.start', {
      runId, executionTarget: { kind: 'session' }, source: { kind: 'inline', definition: {
        version: 1, inputs: [], defaults: { agentTarget, permissionMode: 'read-only' }, blocks: [{
          kind: 'step', id: 'guest', document: document(marker), input: [],
          execution: { conversation: { kind: 'fresh' }, ...(connectedServices ? { connectedServices } : {}) },
          result: { kind: 'text' },
        }],
      } },
    }, onMachine);
    expect(workflow, JSON.stringify(workflow)).toMatchObject({ ok: true, result: { run: { id: runId } } });
    expect(await read('workflow.run.wait', { runId, conditions: ['terminal'] }))
      .toMatchObject({ observation: 'terminal', run: { id: runId, state: 'succeeded' } });
    await waitForFakeClaudeUserText(fake.logPath, text => text.includes(marker));

    await machine.restart();
    expect(WorkflowRunGetResultV1Schema.parse(await read('workflow.run.get', { runId })).run)
      .toMatchObject({ id: runId, state: 'succeeded' });
    for (const other of [owner, stranger]) {
      expect(await other.executeAsPerson('workflow.run.get', { runId })).toMatchObject({ ok: false });
    }
    return;
  }

  const reviewInput = {
    target: { kind: 'detached' }, cwd: machine.workspaceDir, scope: 'repository',
    reviewers: [{ kind: 'engine', engineId: 'claude', runnerAgentTarget: agentTarget,
      ...(connectedServices ? { connectedServices } : {}) }],
    instructions: 'Review these changes.', reviewCommentAuthorIntent: 'open',
  };
  const review = await cli.executeReviewed('review.start', reviewInput, onMachine);
  expect(review, JSON.stringify(review)).toMatchObject({ ok: true, result: { results: [{ ok: true }] } });
  if (!review.ok || !review.result || typeof review.result !== 'object' || !('results' in review.result)
    || !Array.isArray(review.result.results)) throw new Error('Review did not return its detached Run');
  const entry: unknown = review.result.results[0];
  if (!entry || typeof entry !== 'object' || !('result' in entry)) throw new Error('Reviewer did not start');
  expect(ExecutionRunStartResponseSchema.parse(entry.result).runId).toBeTruthy();
  const { reviewId } = ReviewRoundBindingV1Schema.parse('reviewRound' in review.result ? review.result.reviewRound : undefined);
  const reviewRead = { reviewId, includeHeaderArtifact: true } as const;
  const before = ReviewGetResponseV1Schema.parse(await read('review.get', reviewRead));
  expect(before.review).toMatchObject({ reviewId, sourceKind: 'direct', currentRoundOrdinal: 1 });
  expect(before.reviewHeader).toMatchObject({ title: expect.any(String) });

  await machine.restart();
  const after = ReviewGetResponseV1Schema.parse(await read('review.get', reviewRead));
  expect(after.review).toMatchObject({ reviewId, sourceKind: 'direct', currentRoundOrdinal: 1, startedAt: before.review.startedAt });
  expect(after.reviewHeader).toEqual(before.reviewHeader);
  for (const other of [owner, stranger]) {
    expect(await other.executeAsPerson('review.get', reviewRead)).toMatchObject({ ok: false });
  }
}, 600_000);

it('starts and reopens encrypted Reviews on a computer shared with Full access from App and CLI', async () => {
  const { owner, guest, stranger } = people.encrypted;
  const { initGitRepo } = await import('../../src/testkit/uiE2e/gitRepoFixtures');
  const { ExecutionRunStartResponseSchema } = await import('@happier-dev/protocol/execution/runs/responseSchemas');
  const { ReviewGetResponseV1Schema } = await import('@happier-dev/protocol/reviews/reviewListV1');
  const { ReviewRoundBindingV1Schema } = await import('@happier-dev/protocol/reviews/reviewRoundBindingV1');
  const fake = await createIsolatedFakeClaudeControlShim({
    testDir: join(testDir, 'encrypted-full-guest-review'), scenario: 'echo-user-text',
    captureEnvironmentKeys: [], logFullStdin: true, keepLaunchConfigDir: true,
  });
  const machine = await fixture.enrollDaemon(owner, { env: { ...FEATURES, HAPPIER_CLAUDE_PATH: fake.executablePath } });
  await initGitRepo({ repoDir: machine.workspaceDir });
  await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'full', principal: { kind: 'account', accountId: accountIdOf(guest) },
  });
  expect(await accept(owner, 'machines.access.prepareKeys', machine.target)).toEqual({ kind: 'prepared' });
  const { machineId } = machine.target;
  const placement = {
    executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir } },
  } as const;
  const { choice: connectedServices } = await connectAccount(guest);
  const review = {
    target: { kind: 'detached' }, cwd: machine.workspaceDir, scope: 'repository',
    reviewers: [{ kind: 'engine', engineId: 'claude', runnerAgentTarget: agentTarget, connectedServices }],
    instructions: 'Review these changes.', reviewCommentAuthorIntent: 'open',
  };
  const cli = await guest.actionsFromAccountCli();
  const launched = {
    cli: await cli.executeReviewed('review.start', review, placement),
    app: await guest.withPersonActionClient(execute => execute('review.start', review, placement)),
  };
  // One after the other: every App read signs in to the same App storage of this process.
  const reviews: { read: { reviewId: string; includeHeaderArtifact: true }; opened: ReturnType<typeof ReviewGetResponseV1Schema.parse> }[] = [];
  for (const [surface, result] of Object.entries(launched)) {
    if (!result.ok || !result.result || typeof result.result !== 'object' || !('reviewRound' in result.result)
      || !('results' in result.result) || !Array.isArray(result.result.results)) {
      throw new Error(`${surface} did not start a Review: ${JSON.stringify(result)}`);
    }
    const reviewer: unknown = result.result.results[0];
    if (!reviewer || typeof reviewer !== 'object' || !('result' in reviewer)) throw new Error(`${surface} did not start a reviewer`);
    expect(ExecutionRunStartResponseSchema.parse(reviewer.result).runId).toBeTruthy();
    const { reviewId } = ReviewRoundBindingV1Schema.parse(result.result.reviewRound);
    const read = { reviewId, includeHeaderArtifact: true } as const;
    const opened = ReviewGetResponseV1Schema.parse(await accept(guest, 'review.get', read));
    expect(opened.review).toMatchObject({ reviewId, sourceKind: 'direct', currentRoundOrdinal: 1 });
    expect(opened.reviewHeader).toMatchObject({ title: expect.any(String) });
    reviews.push({ read, opened });
  }
  expect(reviews[0]?.read.reviewId).not.toEqual(reviews[1]?.read.reviewId);
  await machine.restart();
  for (const { read, opened } of reviews) {
    const reopened = ReviewGetResponseV1Schema.parse(await accept(guest, 'review.get', read));
    expect(reopened.review).toMatchObject({ reviewId: read.reviewId, startedAt: opened.review.startedAt });
    expect(reopened.reviewHeader).toEqual(opened.reviewHeader);
    for (const other of [owner, stranger]) {
      expect(await other.executeAsPerson('review.get', read)).toMatchObject({ ok: false });
    }
  }
}, 600_000);

it.each(['delete', 'move'] as const)("runs the schedule of a bundled Bot template in an encrypted guest's own Session on a computer shared with them, until they %s it", async end => {
  const { guest, agent, machine, namedAccount, keys, askedFor, signedInWith, database, makeDue, stillDue } = await guestSchedules(`template-${end}`);
  // As the pages send it: only the input says which computer is meant.
  const act = async (execute: Execute, actionId: ActionId, input: unknown) => {
    const settled = await execute(actionId, input);
    if (!settled.ok) throw new Error(`${actionId} refused: ${JSON.stringify(settled)}`);
    return settled.result;
  };
  const guestMachine = await fixture.enrollDaemon(guest, { env: { ...FEATURES, HAPPIER_CLAUDE_PATH: agent.executablePath } });
  // As shipped. Its first task and its schedule say the same words.
  const { content } = JSON.parse(await readFile(join(repoRootDir(), 'packages/plugins/bot-templates/resources/bots/machine-caretaker.json'), 'utf8')) as {
    content: { firstTask: string; pausedWorkflows: { kind: string; definition: unknown; trigger: object }[] } };
  const workflow = content.pausedWorkflows.find(({ kind }) => kind === 'inline');
  if (!workflow) throw new Error('The template has no schedule');
  const task = content.firstTask;
  try {
    const answers = (transcript: unknown) => JSON.stringify(transcript).match(/FAKE_CLAUDE_ECHO_[0-9a-f]+/gu)?.length ?? 0;
    // The guest's Session does the template's first task, and gets the template's schedule as its Automations page adds one.
    const { sessionId, automationId, perAnswer } = await guest.withPersonActionClient(async execute => {
      const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, await execute('session.spawn_new', {
        executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir }, agentTarget, permissionMode: 'read-only',
        approvalProfileId: null, connectedServices: namedAccount.choice, terminal: { mode: 'plain' } }));
      const session = started.ok ? SessionSpawnNewActionResultV1Schema.safeParse(started.result).data : undefined;
      if (session?.type !== 'success') throw new Error(`Session start: ${JSON.stringify(started)}`);
      const { sessionId } = session;
      await act(execute, 'session.message.send', { sessionId, message: task, reply: 'none' });
      const answer = fakeClaudeEchoResponseText(await waitForFakeClaudeUserText(agent.logPath, seen => seen.includes(task)));
      let transcript: unknown;
      await waitFor(async () => JSON.stringify(transcript = await act(execute, 'session.transcript.get', { sessionId })).includes(answer),
        { timeoutMs: 60_000, intervalMs: 1_000, context: 'the answer to the first task' });
      const { set } = WorkflowTriggerWriteResultV1Schema.parse(await act(execute, 'workflow.trigger.add', { lifetimeSession: { sessionId },
        target: { kind: 'inline', definition: workflow.definition }, trigger: { ...workflow.trigger, enabled: true } }));
      expect(set.enabled).toBe(true);
      return { sessionId, automationId: set.automationId, perAnswer: answers(transcript) };
    });
    const triggerId = String(database.prepare('SELECT "id" FROM "AutomationTrigger" WHERE "automationId" = ?').get(automationId)?.id);

    /** The guest switches the schedule on or off on the command line of their own computer. */
    const byApp = <T>(run: (execute: Execute) => Promise<T>) => guest.withPersonActionClient(run);
    const byCommandLine = <T>(run: (execute: Execute) => Promise<T>) => run((actionId, input) => guest.execute(actionId, input));
    const turn = (enabled: boolean) => byCommandLine(async execute => {
      const { sets } = WorkflowTriggerListResultV1Schema.parse(await act(execute, 'workflow.trigger.list', { lifetimeSession: { sessionId } }));
      const set = sets.find(row => row.automationId === automationId);
      if (!set) throw new Error(`The Session has no schedule: ${JSON.stringify(sets)}`);
      const { set: saved } = WorkflowTriggerWriteResultV1Schema.parse(await act(execute, 'workflow.trigger.update', { automationId, expectedRevision: set.revision, patch: { enabled } }));
      expect(saved.enabled).toBe(enabled);
    });
    const isActive = async () => (await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, sessionId)).active;
    const runs = async () => AutomationV3RunListResponseSchema.parse((await fetchJson<unknown>(`${fixture.server.baseUrl}/v3/automations/${automationId}/runs`,
      { headers: { Authorization: `Bearer ${guest.credentials.token}` } })).data).runs;
    /** The first task is the first; each start adds one message and one answer to the same Session. */
    let starts = 0;
    const answersOnce = async () => {
      starts += 1;
      await makeDue(triggerId);
      let state: unknown;
      await waitFor(async () => {
        const rows = await runs();
        state = rows.map(run => [run.state, run.errorCode]);
        return rows.filter(run => run.state === 'succeeded').length === starts;
      }, { timeoutMs: 120_000, intervalMs: 1_000, failFast: true, context: `start ${starts} ends` })
        .catch(async cause => { throw new Error(`Start ${starts}: ${JSON.stringify({ state, asked: (await askedFor(task)).length })}`, { cause }); });
      const asked = await askedFor(task);
      expect(asked).toHaveLength(starts + 1);
      expect(asked.map(({ environment }) => environment)).toEqual(signedInWith(...asked.map(() => namedAccount)));
      await byApp(async execute => {
        const transcript = await act(execute, 'session.transcript.get', { sessionId });
        expect(answers(transcript), JSON.stringify(transcript)).toBe(perAnswer * (starts + 1));
        expect(JSON.stringify(transcript)).toContain(fakeClaudeEchoResponseText(asked.at(-1)!.prompt));
      });
    };
    /** The Home looks at its schedules, starts the owner's, and this one brings no message. */
    const writesNothing = async (until: () => Promise<boolean>) => {
      const before = (await askedFor(task)).length;
      const ownerSchedule = await makeDue(triggerId);
      await makeDue(ownerSchedule.triggerId);
      await waitFor(async () => !stillDue(ownerSchedule.triggerId) && await until(), { timeoutMs: 60_000, intervalMs: 1_000, context: 'the Home looked at its schedules' });
      expect((await askedFor(task)).length).toBe(before);
    };

    await answersOnce();
    // The Session has stopped: the schedule wakes it.
    await byApp(async execute => { await act(execute, 'session.stop', { sessionId }); });
    await waitFor(async () => !(await isActive()), { timeoutMs: 90_000, intervalMs: 1_000, context: 'the Session stopped' });
    await answersOnce();
    await machine.restart();
    await answersOnce();

    if (end === 'move') {
      // The guest moves the Session to their own computer.
      await byApp(async execute => { await act(execute, 'session.handoff', { sessionId, targetMachineId: guestMachine.target.machineId, targetPath: guestMachine.workspaceDir }); });
      // On their own computer it goes on with their account, also after a stop.
      await byApp(async execute => {
        const goesOn = async (text: string) => {
          await act(execute, 'session.message.send', { sessionId, message: text, reply: 'none' });
          const answer = fakeClaudeEchoResponseText(await waitForFakeClaudeUserText(agent.logPath, seen => seen.includes(text)));
          await waitFor(async () => JSON.stringify(await act(execute, 'session.transcript.get', { sessionId })).includes(answer),
            { timeoutMs: 90_000, intervalMs: 1_000, context: `the answer to ${text}` });
          expect((await askedFor(text)).map(({ environment }) => environment)).toEqual(signedInWith(namedAccount));
        };
        await goesOn(`guest-moved-${randomUUID()}`);
        await act(execute, 'session.stop', { sessionId });
        await waitFor(async () => !(await isActive()), { timeoutMs: 90_000, intervalMs: 1_000, context: 'the moved Session stopped' });
        await goesOn(`guest-moved-later-${randomUUID()}`);
      });
      // The start on the shared computer says why it can't go on.
      let refused: unknown;
      await writesNothing(async () => {
        refused = (await runs()).filter(run => run.state !== 'succeeded').map(({ state, errorCode }) => ({ state, errorCode }));
        return JSON.stringify(refused).includes('failed');
      }).catch(cause => { throw new Error(`The start after the move: ${JSON.stringify(refused)}`, { cause }); });
      expect(refused).toEqual([{ state: 'failed', errorCode: 'workflow_conversation_unavailable' }]);
    } else {
      // The same from the command line.
      await turn(false);
      const switchedOff = (await runs()).length;
      await writesNothing(async () => true);
      expect(await runs()).toHaveLength(switchedOff);
      await turn(true);
      await answersOnce();

      // Deleting the Session takes its schedule along.
      await byApp(async execute => {
        await act(execute, 'session.stop', { sessionId });
        await waitFor(async () => !(await isActive()), { timeoutMs: 90_000, intervalMs: 1_000, context: 'the Session stopped' });
        await act(execute, 'session.delete', { sessionId });
        const { sets } = WorkflowTriggerListResultV1Schema.parse(await act(execute, 'workflow.trigger.list', { scope: 'account_all' }));
        expect(sets.map(set => set.automationId)).not.toContain(automationId);
      });
    }
    expect((await filesContaining(machine.homeDir, keys)).filter(path => path.endsWith('.log'))).toEqual([]);
  } finally { database.close(); }
});
