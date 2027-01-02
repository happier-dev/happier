// @happier-test-required-tools docker

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveCliHomeStoragePaths } from '../../../../apps/cli/src/configuration/homeStoragePaths';
import { readStoredMachineRegistration, resolveMachineRegistrationPath } from '@happier-dev/cli-common/firstPartyRuntime/cliMachineRegistration';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { DatabaseSync } from 'node:sqlite';
import type { WebSocket } from 'ws';
import tweetnacl from 'tweetnacl';
import { afterAll, afterEach, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { connectUiActionClient, connectUiPersonActionClient, readUiTargetedPluginProjection, installBundledPluginUiDeclarationsForTests, installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary, observeUiAccountsKeptElsewhere } from '@happier-tests/ui-action-client';
import { CONVERSATION_CORE_PLUGIN_ID_V1, CONVERSATION_MANAGEMENT_ACTION_IDS_V1,
  ConversationBindingCreateResultV1Schema, ConversationBindingResolveResultV1Schema,
  ConversationConnectionCreateResultV1Schema, ConversationConnectionListResultV1Schema } from '@happier-dev/channels-protocol/v1';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { SharedSavedSecretMutationOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { EXECUTION_RUN_START_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { SessionNeedsYouRaiseOutputV1Schema } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { ActionApprovalRequestCreatedResultSchema, ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ArtifactAccessGrantMutationResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { InternalTaskMutationOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { AutomationV3RunListResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import type { ConnectedServiceBindingSelectionV2, ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connectedServiceBindings';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { QualifiedConnectedAccountCredentialMutationSuccessV4Schema, QualifiedConnectedAccountCredentialMutationV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountCredentialMutationV4';
import { QualifiedConnectedAccountGroupResponseV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { ExecutionRunStartResponseSchema as DetachedRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { LaunchProfileArtifactReferenceV1Schema } from '@happier-dev/protocol/launchProfiles/launchProfileArtifactV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { HomeGovernancePolicyProjectionV1Schema, HomeGovernanceProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { PluginTargetedContributionSelectionV1Schema } from '@happier-dev/protocol/plugins/ui/targetedContributions';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { ProviderConnectionIdSchema, normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { TeamMembershipAdmissionV1Schema } from '@happier-dev/protocol/teams/membership';
import { TeamCreationResultV1Schema, TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { WorkflowDefinitionCreateResultV1Schema, WorkflowDefinitionGetResultV1Schema, WorkflowInvocationGetResultV1Schema, WorkflowInvocationListResultV1Schema, WorkflowRunGetResultV1Schema, WorkflowRunListResultV1Schema, WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerListResultV1Schema, WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { decodeExternalActionHttpBodyV1, encodeExternalActionHttpBodyV1, EXTERNAL_ACTION_HTTP_BODY_HEADER_V1 } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import type { RecordedHttpProxyRequest } from '../../src/testkit/httpRequestRecordingProxy';
import { bindMachineAccessActionHttpRequestV1 } from '@happier-dev/protocol/actions/machineAccessActionFamily';
import { bindScopedWorkflowOriginReportPath, WORKFLOW_ORIGIN_REPORT_GRANT_KIND, workflowOriginReportLocalIdPrefix } from '@happier-dev/protocol/workflows/workflowOriginReportV1';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../../../plugins/triage/src/internalTasks/configuration';
import { projectBundledPluginUiDeclaration } from '../../../../apps/cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';
import { createCliActionApprovalPresenter } from '../../../../apps/cli/src/cli/actions/createCliActionApprovalPresenter';
import { readIndexedBundledDeclarationManifest } from '../../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { prepareSavedSecretResourceCreateForOperation } from '../../../../apps/cli/src/settings/secrets/hydrateSavedSecretCatalog';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { buildTestAccountCliAuthCredentials } from '../../src/testkit/cliAuth';
import { readEncryptedAccountWritePolicy, upsertEncryptedAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { createIsolatedFakeClaudeControlShim, fakeClaudeEchoResponseText, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { createOwnAcpAgent } from '../../src/testkit/ownAcpAgent';
import { repoRootDir } from '../../src/testkit/paths';
import { startChannelTransportBoundary } from '../../src/testkit/providers/channelTransportBoundary';
import { pairRecoveryMachineFixture } from '../../src/testkit/recoveryMachinePairing';
import { readTrackedRunnerPid } from '../../src/testkit/providers/harness/daemonRunnerContinuity';
import { createRunDirs } from '../../src/testkit/runDir';
import { bindSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { startCliAuthLoginForTerminalConnect } from '../../src/testkit/uiE2e/cliTerminalConnect';
import { loadTerminalEnrollmentApprover } from '../../src/testkit/daemon/projectDaemonEnrollment';
import { OFFICE_ACTION_REFS } from '../../../plugins/document-previews/src/office/officeActionIds';
import { GITHUB_SCM_HOSTING_PROVIDER_ID } from '../../../plugins/scm-github/src/adapter';
import { execGit, initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';

const FEATURES = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
const SERVICE = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
const onAccount = (binding: ConnectedServiceBindingSelectionV2): ConnectedServiceBindingsV2 => ({
  v: 2, bindingsByServiceId: { [buildQualifiedPluginContributionKey(SERVICE)]: binding },
});
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const modes = ['plain', 'encrypted'] as const;
type Mode = typeof modes[number];
type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;
type Execute = Parameters<Parameters<Person['withPersonActionClient']>[0]>[0];
const document = (text: string) => ({ text, references: [], attachments: [] });

let fixture: ProjectDaemonFixture;
let testDir: string;
let encryptedOutsider: Person;
let guestWorkflowTeamId: string;
let people: Record<Mode, Readonly<{ owner: Person; guest: Person; stranger: Person }>>;
const restore: (() => void)[] = [];
let beforeReportRequest: ((request: RecordedHttpProxyRequest) => Promise<void>) | undefined;
let beforeReportResponse: ((path: string) => Promise<void>) | undefined;

function reportCustody(sessionId: string, runId: string) {
  const database = new DatabaseSync(join(fixture.server.dataDir, 'happier-server-light.sqlite'), { readOnly: true });
  try {
    const prefix = workflowOriginReportLocalIdPrefix(runId);
    return {
      grant: database.prepare('SELECT "resourceRevision" FROM "MachineSecretGrant" WHERE "kind" = ? AND "sessionId" = ? AND "name" = ?')
        .get(WORKFLOW_ORIGIN_REPORT_GRANT_KIND, sessionId, runId)?.resourceRevision ?? null,
      stored: database.prepare('SELECT "localId" FROM "SessionMessage" WHERE "sessionId" = ? AND substr("localId", 1, ?) = ?')
        .all(sessionId, prefix.length, prefix).map(row => row.localId),
    };
  } finally { database.close(); }
}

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
  return { key, ref, credentialRevision, choice: onAccount({ source: 'connected', selection: 'profile', profileId: ref.accountId }) };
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
    serverStartupTimeoutMs: 180_000,
    advertiseRequestObservationEndpoint: true,
    requestObservation: {
      captureRequestBody: request => request.path.endsWith('/machine-secret-grants') || request.path.endsWith('/workflow-origin-report'),
      captureResponseBody: request => request.path.endsWith('/workflow-origin-report'),
      onRequestStart: request => beforeReportRequest?.(request),
      beforeForwardResponse: request => beforeReportResponse?.(request.path),
    },
    serverEnv: { ...FEATURES, HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
  const encrypted = { owner: await fixture.createAccount('encrypted-owner'), guest: await fixture.createAccount('encrypted-guest'),
    stranger: await fixture.createAccount('encrypted-stranger') };
  encryptedOutsider = await fixture.createAccount('encrypted-replay-outsider');
  await fixture.claimHomeOwner(encrypted.owner);
  // The Home owner's recommendation decides whether the next new Accounts are encrypted.
  const home = HomeGovernanceProjectionV1Schema.parse(await accept(encrypted.owner, 'home.governance.get', {}));
  HomeGovernancePolicyProjectionV1Schema.parse(await accept(encrypted.owner, 'home.policy.set', {
    expectedRevision: home.policy.revision, confirmWidening: true,
    authenticationPolicy: { v: 1, permittedAccountModes: ['e2ee', 'plain'], recommendedProvisioningMode: 'plain' } }));
  const plain = { owner: await fixture.createAccount('plain-owner', { encryptionMode: 'plain' }),
    guest: await fixture.createAccount('plain-guest', { encryptionMode: 'plain' }),
    stranger: await fixture.createAccount('plain-stranger', { encryptionMode: 'plain' }) };
  const team = TeamCreationResultV1Schema.parse(await accept(encrypted.owner, 'teams.create', { v: 1, name: 'Guest Workflow',
    initialOwnerAccountId: accountIdOf(encrypted.owner), requestKey: randomUUID() }));
  guestWorkflowTeamId = team.id;
  for (const person of [encrypted.guest, encrypted.stranger, ...Object.values(plain)]) {
    await accept(encrypted.owner, 'teams.members.add', { v: 1, teamId: team.id, accountId: accountIdOf(person),
      role: 'member', historyAccess: 'all_existing' });
  }
  people = { plain, encrypted };
}, 600_000);
// Every case enrolls computers of its own; kept running, they add up to more memory than one test runner has.
afterEach(async () => { await fixture?.stopDaemons(); }, 180_000);
afterAll(async () => { for (const undo of restore) undo(); await fixture?.stop(); }, 180_000);

type ReportJourney = 'ordinary' | 'restart before Agent acceptance' | 'withdraw before storage';
const appWorkflowCases = [
  ...modes.flatMap(mode => (['full', 'restricted', 'own'] as const).map(access => ({ mode, access, journey: 'ordinary' } as const))),
  ...(['restart before Agent acceptance', 'withdraw before storage'] satisfies readonly ReportJourney[])
    .map(journey => ({ mode: 'encrypted', access: 'full', journey } as const)),
];

it.each(appWorkflowCases)(
  'handles an Agent Workflow start through the App ($mode, $access) — $journey', async ({ mode, access, journey }) => {
    const { owner, guest, stranger: author } = people[mode];
    const custodian = access === 'own' ? guest : owner;
    const usesScopedSend = access === 'restricted' || (mode === 'encrypted' && access === 'full');
    const fake = await createIsolatedFakeClaudeControlShim({
      testDir: join(testDir, `app-approved-${mode}-${access}`), scenario: 'echo-user-text-with-session-mcp',
      captureEnvironmentKeys: [], logFullStdin: usesScopedSend, keepLaunchConfigDir: true,
    });
    const pairingIdentity = mode === 'encrypted'
      ? { ...custodian, uiCredentials: buildTestAccountCliAuthCredentials({ auth: custodian.auth, mode: 'legacy' }) }
      : custodian;
    const runnerSignIns = Object.fromEntries(Object.keys(process.env)
      .filter(name => /^(?:ANTHROPIC|CLAUDE)/u.test(name)).map(name => [name, undefined]));
    const machine = await fixture.enrollDaemon(pairingIdentity,
      { env: { ...runnerSignIns, ...FEATURES, HAPPIER_CLAUDE_PATH: fake.executablePath } });
    if (access !== 'own') {
      expect(await accept(owner, 'machines.access.grant.set', {
        ...machine.target, level: 'view', accessClass: access, principal: { kind: 'account', accountId: accountIdOf(guest) },
      })).toMatchObject({ kind: 'saved' });
      if (mode === 'encrypted') {
        expect(await accept(owner, 'machines.access.prepareKeys', machine.target)).toEqual({ kind: 'prepared' });
      }
    }

    const marker = `workflow-report-${randomUUID()}`;
    const definitionId = randomUUID();
    const saved = WorkflowDefinitionCreateResultV1Schema.parse(await accept(author, 'workflow.definition.create', {
      definitionId, metadata: { title: marker }, definition: {
        version: 1, inputs: [], defaults: { agentTarget, permissionMode: 'read-only' }, blocks: [{
          kind: 'step', id: 'answer', document: document(marker), input: [],
          execution: { conversation: { kind: 'fresh' } }, result: { kind: 'text' },
        }],
      },
    }));
    expect(await author.executeReviewed('artifact.access.grants.set', {
      artifactId: definitionId, principal: { kind: 'account', accountId: accountIdOf(guest) }, accessLevel: 'view',
    })).toMatchObject({ ok: true });

    const credential = await connectAccount(guest);
    await accept(guest, 'connectedServices.accounts.default.set', {
      account: credential.ref, agentId: 'claude', makeDefault: true, machineId: machine.target.machineId,
    });
    const directSession = usesScopedSend ? undefined : await fixture.assertKnownGoodSessionControl(guest, machine, {
      agentTarget, surface: 'person', permissionMode: 'default', connectedServices: credential.choice,
    });
    await guest.withPersonActionClient(async (execute, compose, openSession) => {
      const wakeText = `ready-${randomUUID()}`;
      const startAskingSession = async (wakeText: string) => {
        const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId,
          await execute('session.spawn_new', {
            executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
            agentTarget, permissionMode: 'default', approvalProfileId: null, connectedServices: credential.choice,
            terminal: { mode: 'plain' }, initialInput: { text: wakeText },
            ...(mode === 'encrypted' && access === 'full' ? { transcriptStorage: 'persisted' } : {}),
          }));
        if (!started.ok) throw new Error(`Session start refused: ${JSON.stringify(started)}`);
        const session = SessionSpawnNewActionResultV1Schema.parse(started.result);
        if (session.type !== 'success') throw new Error(`Session start: ${JSON.stringify(session)}`);
        return session;
      };
      const { sessionId } = directSession ?? await startAskingSession(wakeText);
      const sibling = journey === 'withdraw before storage' ? await startAskingSession(`sibling-${randomUUID()}`) : undefined;
      if (mode === 'encrypted' && access !== 'own') expect(sessionId).toMatch(/^scoped-start-/u);
      expect(storedSession(sessionId).accountId).toBe(accountIdOf(guest));

      const page = usesScopedSend ? await openSession(sessionId) : undefined;
      if (page) {
        onTestFinished(page.close);
        const input = await waitForFakeClaudeUserText(fake.logPath, text => text.includes(wakeText));
        const answer = fakeClaudeEchoResponseText(input);
        await waitFor(() => page.text().includes(answer), { context: 'the open Session receives the warm-up reply' });
      }
      const deliver = usesScopedSend ? async (text: string) => {
        const sent = await compose(sessionId, text);
        expect(sent, JSON.stringify(sent)).toMatchObject({ type: 'success' });
        expect(sent).not.toHaveProperty('wakeFailureReceipt', expect.anything());
      } : undefined;
      const agent = await bindSessionMcpAgent({
        sessionId, executeAsPerson: execute, logPath: fake.logPath, ...(usesScopedSend ? { alreadyWarmed: true } : {}),
      });
      const agentPolicy = { actionId: 'workflow.run.start', audience: 'agent' } as const;
      expect(await execute('actions.policy.set', { ...agentPolicy, mode: 'ask_first' })).toMatchObject({ ok: true });
      const runId = randomUUID();
      const reportPath = bindScopedWorkflowOriginReportPath(sessionId);
      const release = Promise.withResolvers<void>();
      let reportHeld = false;
      let heldReportRequestId: number | undefined;
      const readProofFrame = ({ body }: RecordedHttpProxyRequest) =>
        body?.complete && !body.truncated ? decodeExternalActionHttpBodyV1(JSON.parse(body.text)) : null;
      const findCompletedReport = (path: string) => fixture.requestProxy?.entries().find(entry =>
        entry.statusCode === 200 && entry.path === path && readProofFrame(entry));
      const scopedRead = (path: string, captured: RecordedHttpProxyRequest, body: unknown) => {
        const proof = readProofFrame(captured);
        const auth = captured.headers.authorization;
        if (!proof || typeof auth !== 'string') throw new Error('Expected the Session’s authenticated report request');
        const frame = encodeExternalActionHttpBodyV1(proof.headers, body);
        if (!frame) throw new Error('Expected a valid Session proof frame');
        return fetchJson(new URL(path, fixture.server.baseUrl).href, { method: 'POST',
          headers: { Authorization: auth, 'Content-Type': 'application/json', [EXTERNAL_ACTION_HTTP_BODY_HEADER_V1]: 'v1' },
          body: JSON.stringify(frame) });
      };
      const downgrade = async () => {
        const request = bindMachineAccessActionHttpRequestV1('machines.access.grant.set', {
          ...machine.target, level: 'view', accessClass: 'restricted',
          principal: { kind: 'account', accountId: accountIdOf(guest) },
        });
        expect(await fetchJson(new URL(request.path, fixture.server.baseUrl).href, { method: request.method,
          headers: { Authorization: `Bearer ${owner.auth.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(request.body) })).toMatchObject({ status: 200, data: { kind: 'saved' } });
      };
      if (journey === 'withdraw before storage') {
        // Capture the Session proof during startup, then hold every later read before Home can store the report.
        await waitFor(() => Boolean(findCompletedReport(reportPath)), { context: 'asking Session performs its first signed report read' });
        beforeReportRequest = async request => {
          if (request.path !== reportPath) return;
          heldReportRequestId ??= request.id;
          reportHeld = true;
          await release.promise;
        };
      }
      if (journey === 'restart before Agent acceptance') beforeReportResponse = async path => {
        if (path !== reportPath || reportCustody(sessionId, runId).stored.length === 0) return;
        reportHeld = true;
        await release.promise;
      };
      try {
        const asked = await agent.execute('workflow.run.start', {
          runId, source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision },
        }, deliver);
        if (access === 'restricted') {
          expect(asked).toMatchObject({ ok: false, errorCode: 'action_disabled', details: {
            reason: 'disabled_by_policy', authenticatedRuntime: false,
          } });
          return;
        }
        if (!asked.ok) throw new Error(`The Session could not ask: ${JSON.stringify(asked)}`);
        const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(asked.result);
        const approved = await execute('approval.request.decide', { artifactId, decision: 'approve' });
        expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true });
        if (approved.ok) expect(approved.result).toMatchObject({ execution: { ok: true } });

        const read = async (actionId: ActionId, input: unknown) => {
          const response = await execute(actionId, input);
          if (!response.ok) throw new Error(`${actionId} refused: ${JSON.stringify(response)}`);
          return response.result;
        };
        const readRun = async () => WorkflowRunGetResultV1Schema.parse(await read('workflow.run.get', { runId }));
        const settled = await read('workflow.run.wait', { runId, timeoutSeconds: 180, conditions: ['terminal', 'attention'] });
        expect(settled, JSON.stringify(settled)).toMatchObject({ observation: 'terminal', run: { id: runId, state: 'succeeded' } });
        const { run, acceptedContext } = await readRun();
        expect(run.origin).toMatchObject({ kind: 'direct', originSessionId: sessionId });
        if (journey !== 'ordinary') {
          await waitFor(() => reportHeld, { context: journey, timeoutMs: 60_000 });
          if (journey === 'withdraw before storage') {
            expect(reportCustody(sessionId, runId)).toEqual({ grant: run.revision, stored: [] });
            const readWithoutSessionProof = async (token: string) => fetchJson(new URL(reportPath, fixture.server.baseUrl).href, {
              method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ operation: 'pull' }),
            });
            for (const person of [owner, guest]) expect((await readWithoutSessionProof(person.auth.token)).status).toBe(403);
            if (!sibling || !heldReportRequestId) throw new Error('Expected authenticated Sessions and a pending report');
            const siblingPath = bindScopedWorkflowOriginReportPath(sibling.sessionId);
            await waitFor(() => Boolean(findCompletedReport(siblingPath)), { context: 'sibling Session performs a signed report read' });
            const siblingProof = findCompletedReport(siblingPath);
            const askingProof = findCompletedReport(reportPath);
            if (!siblingProof || !askingProof) throw new Error('Expected both Sessions’ signed report requests');
            const request = { operation: 'current', runId, revision: run.revision };
            expect(await scopedRead(siblingPath, siblingProof, request)).toMatchObject({ status: 200, data: { current: false } });
            expect((await scopedRead(reportPath, siblingProof, { operation: 'pull' })).status).toBe(403);
            const grantPath = `/v1/sessions/${sessionId}/machine-secret-grants`;
            const signInRequest = fixture.requestProxy?.entries()
              .filter(entry => entry.path === grantPath && entry.statusCode === 200)
              .map(entry => readProofFrame(entry)?.body ?? (entry.body?.complete ? JSON.parse(entry.body.text) : null))
              .find(body => body && typeof body === 'object' && 'operation' in body && body.operation === 'read');
            if (!signInRequest) throw new Error('Expected the Session’s genuine credential read request');
            expect((await scopedRead(grantPath, askingProof, signInRequest)).status).toBe(403);
            await downgrade();
            expect(reportCustody(sessionId, runId)).toEqual({ grant: null, stored: [] });
            release.resolve();
            await waitFor(() => fixture.requestProxy?.entries().some(entry =>
              entry.id === heldReportRequestId && entry.endedAtMs !== null) === true, { context: 'the pending report read settles after access drops' });
            expect(reportCustody(sessionId, runId)).toEqual({ grant: null, stored: [] });
            expect((await readRun()).run).toMatchObject({ state: 'succeeded', originDeliveryAckRevision: 0 });
            return;
          }
          expect(reportCustody(sessionId, runId)).toEqual({
            grant: null, stored: [`${workflowOriginReportLocalIdPrefix(runId)}${run.revision}`],
          });
          expect((await readRun()).run.originDeliveryAckRevision).toBe(0);
          const runnerPid = await readTrackedRunnerPid({ daemon: machine.daemon.state, sessionId });
          beforeReportResponse = undefined;
          await machine.restart(async () => {
            process.kill(runnerPid, 'SIGKILL');
            release.resolve();
          });
          await deliver?.(`reopen asking Session ${randomUUID()}`);
        }
        if (mode === 'encrypted' && access === 'full') {
          const { invocationDetails } = WorkflowInvocationListResultV1Schema.parse(await read(
            'workflow.run.invocations.list', { runId, includeContent: true },
          ));
          const execution = invocationDetails?.find(row => row.progress.invocationPath.blockId === 'answer')?.progress.execution;
          if (execution?.kind !== 'session') throw new Error('Workflow did not start a Session');
          const database = new DatabaseSync(join(fixture.server.dataDir, 'happier-server-light.sqlite'), { readOnly: true });
          try {
            const step = database.prepare(`SELECT Session.accountId, Session.originRunId,
              SessionFollowEdge.destinationSessionId AS managerSessionId FROM Session
              LEFT JOIN SessionFollowEdge ON SessionFollowEdge.managerSourceSessionId = Session.id
              WHERE Session.id = ?`).get(execution.sessionId);
            expect(step).toEqual({ accountId: accountIdOf(guest), originRunId: runId, managerSessionId: sessionId });
          } finally { database.close(); }
        }
        // The persisted acknowledgement starts at zero only when admission selected origin delivery.
        expect.soft(run.originDeliveryAckRevision).not.toBeNull();
        expect.soft(acceptedContext.startedBy).toBe('agent');
        if (run.originDeliveryAckRevision !== null) {
          let current = run;
          await waitFor(async () => {
            ({ run: current } = await readRun());
            return current.originDeliveryAckRevision === current.revision;
          }, { context: 'the asking Session acknowledges the terminal report', timeoutMs: 60_000, failFast: true }).catch(error => {
            expect.soft(current.originDeliveryAckRevision, String(error)).toBe(current.revision);
          });
        }
        const transcript = await read('session.transcript.get', { sessionId, includeEvents: true, includeRaw: true });
        expect(transcript).toHaveProperty('items');
        const items = (transcript as { items: { raw?: unknown }[] }).items;
        const reports = items.filter(({ raw }) => {
          const body = JSON.stringify(raw);
          return body?.includes('"workerKind":"workflow_run"') && body.includes(runId);
        });
        expect.soft(reports).toHaveLength(1);
        if (mode === 'encrypted' && access === 'full') {
          const isReportPrompt = (text: string) => text.includes('worker_kind="workflow_run"')
            && text.includes(`worker_id=${JSON.stringify(runId)}`)
            && text.includes('owner_state="succeeded"');
          if (reports.length === 1 && page) {
            const prompt = await waitForFakeClaudeUserText(fake.logPath, isReportPrompt);
            const reply = fakeClaudeEchoResponseText(prompt);
            await waitFor(() => page.text().includes(reply), { context: 'the asking Agent answers after receiving the Workflow report' });
          }
          expect(reportCustody(sessionId, runId)).toEqual({
            grant: null, stored: [`${workflowOriginReportLocalIdPrefix(runId)}${run.revision}`],
          });
          if (journey === 'restart before Agent acceptance') {
            await downgrade();
            const afterDowngrade = await read('session.transcript.get', { sessionId, includeEvents: true, includeRaw: true });
            expect(JSON.stringify(afterDowngrade)).toContain(runId);
            expect(reportCustody(sessionId, runId).stored).toHaveLength(1);
          }
          const providerInputs = await readFakeClaudeLogEvents(fake.logPath);
          expect(providerInputs.filter(event => event.type === 'sdk_stdin'
            && typeof event.userText === 'string' && isReportPrompt(event.userText))).toHaveLength(1);
        }
      } finally {
        beforeReportRequest = undefined;
        beforeReportResponse = undefined;
        release.resolve();
        await agent.stop();
        await execute('actions.policy.reset', agentPolicy);
      }
    }, { surface: 'coreAction', confirmation: 'direct' });
  }, 600_000,
);

it('reads a checkout from a manually started Code step on a Full guest placement', async () => {
  const { owner, guest } = people.plain;
  const machine = await fixture.enrollDaemon(owner, { env: FEATURES });
  const guestId = accountIdOf(guest);
  const ownerId = accountIdOf(owner);
  expect(await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'full', principal: { kind: 'account', accountId: guestId },
  })).toMatchObject({ kind: 'saved' });

  const { machineId } = machine.target;
  const onMachine = {
    executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir } },
  } as const;
  const bytes = await readFile(join(repoRootDir(), 'packages/plugins/document-previews/test/office/fixtures/b.pptx'));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await initGitRepo({ repoDir: machine.workspaceDir });
  await writeFile(join(machine.workspaceDir, 'report.pptx'), bytes);

  await guest.withPersonActionClient(async execute => {
    const act = async (actionId: ActionId, input: unknown) => {
      const result = await execute(actionId, input, onMachine);
      if (!result.ok) throw new Error(`${actionId} refused: ${JSON.stringify(result)}`);
      return result.result;
    };
    const opened = OpenProjectResultV1Schema.parse(await act('projects.open', {
      ...machine.target, source: { kind: 'folder', path: machine.workspaceDir }, materialization: { kind: 'attach' },
    }));
    if (opened.kind !== 'opened') throw new Error(`Project open: ${opened.kind}`);
    const args = { address: { v: 1, source: { kind: 'workspaceFile', machineId,
      workspaceId: opened.workspace.workspaceId, path: 'report.pptx' },
      place: { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:1' }, label: 'Picture 1' } };
    const action = OFFICE_ACTION_REFS.inspect;
    const direct = await act('action.invoke', { action, input: args });
    expect(direct).toMatchObject({ kind: 'inspected', address: { sha256 } });

    const runId = randomUUID();
    const recorded = fixture.requestProxy;
    if (!recorded) throw new Error('Expected the Home request recorder');
    const beforeStart = recorded.entries().length;
    const { run } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
      runId, source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {}, blocks: [{
        kind: 'code', id: 'read-checkout', input: [],
        code: `return await tools.call(${JSON.stringify({ source: 'happier', tool: formatQualifiedPluginActionId(action), args })});`,
      }] } },
    }));
    expect(run.id).toBe(runId);
    const outcome = await act('workflow.run.wait', { runId, timeoutSeconds: 180, conditions: ['terminal', 'attention'] });
    const details = WorkflowInvocationListResultV1Schema.parse(await act(
      'workflow.run.invocations.list', { runId, includeContent: true },
    )).invocationDetails;
    const code = details?.find(row => row.progress.invocationPath.blockId === 'read-checkout');
    expect(outcome, JSON.stringify(code?.progress.reason)).toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
    expect(code?.progress.result).toEqual(direct);
    const checkoutRequests = recorded.entries().slice(beforeStart).filter(row => row.path.startsWith(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/`));
    const checkoutAccounts = checkoutRequests.map(row => {
      const authorization = row.headers.authorization;
      return typeof authorization === 'string' ? readAccountIdFromToken(authorization.replace(/^Bearer /u, '')) : null;
    });
    expect(checkoutAccounts).toContain(guestId);
    expect(checkoutAccounts).not.toContain(ownerId);
  });
}, 600_000);

it("starts a plain guest's saved Workflow with their Preset on a Restricted computer", async () => {
  const { owner, guest } = people.plain;
  const presetVariable = 'WORKFLOW_GUEST_PRESET';
  const presetValue = randomUUID();
  const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'pressed-plain-preset'),
    captureEnvironmentKeys: [presetVariable], logFullStdin: true, scenario: 'echo-user-text', keepLaunchConfigDir: true });
  const machine = await fixture.enrollDaemon(owner, { env: { ...FEATURES, HAPPIER_CLAUDE_PATH: agent.executablePath } });
  expect(await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'restricted',
    principal: { kind: 'account', accountId: accountIdOf(guest) } })).toMatchObject({ kind: 'saved' });
  const account = await connectAccount(guest);
  const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: randomUUID(), name: 'Guest Workflow Preset',
    createdAt: Date.now(), updatedAt: Date.now(),
    extraEnvironmentVariables: [{ name: presetVariable, value: presetValue, isSecret: false }] });
  expect(await accept(guest, 'launch_profiles.create', { profile: preset, expectedRevision: 'absent' }))
    .toMatchObject({ status: 'updated', id: preset.id });
  const { machineId } = machine.target;
  const onMachine = { executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir } } } as const;

  await guest.withPersonActionClient(async execute => {
    const act = async (actionId: ActionId, input: unknown) => {
      const result = await execute(actionId, input, onMachine);
      if (!result.ok) throw new Error(`${actionId} refused: ${JSON.stringify(result)}`);
      return result.result;
    };
    const startStep = async (profileId?: string) => {
      const prompt = `pressed-plain-${randomUUID()}`;
      const { definitionId, revision } = WorkflowDefinitionCreateResultV1Schema.parse(await act('workflow.definition.create', {
        definitionId: randomUUID(), metadata: { title: prompt }, definition: {
          version: 1, inputs: [], defaults: { agentTarget, permissionMode: 'read-only' }, blocks: [{
            kind: 'step', id: 'answer', document: document(prompt), input: [],
            execution: { conversation: { kind: 'fresh' }, connectedServices: account.choice, ...(profileId ? { profileId } : {}) },
            result: { kind: 'text' },
          }],
        },
      }));
      const { run } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
        runId: randomUUID(), executionTarget: { kind: 'session' }, source: { kind: 'saved', definitionId, revision },
      }));
      const outcome = await act('workflow.run.wait', { runId: run.id, timeoutSeconds: 180, conditions: ['terminal', 'attention'] });
      const { invocationDetails } = WorkflowInvocationListResultV1Schema.parse(await act(
        'workflow.run.invocations.list', { runId: run.id, includeContent: true },
      ));
      const step = invocationDetails?.find(row => row.progress.invocationPath.blockId === 'answer');
      expect(outcome, JSON.stringify(step?.progress.reason)).toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
      if (step?.progress.execution?.kind !== 'session') throw new Error('Workflow did not start a Session');
      expect(storedSession(step.progress.execution.sessionId)).toEqual({ accountId: accountIdOf(guest), keyCopy: null });
      const events = await readFakeClaudeLogEvents(agent.logPath);
      const message = events.find(event => event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(prompt));
      expect(message).toBeDefined();
      const launch = events.find(event => event.type === 'invocation' && event.invocationId === message?.invocationId);
      expect(launch).toBeDefined();
      return launch?.environmentAttestation?.[presetVariable];
    };
    expect((await startStep())?.present).not.toBe(true);
    expect(await startStep(preset.id)).toMatchObject({ sha256: createHash('sha256').update(presetValue).digest('hex') });
  });
});

it.each(['online', 'offline'] as const)("starts an encrypted guest's Workflow after the Restricted computer's owner turns encryption on (%s)", async availability => {
  const { owner: teamOwner, guest } = people.encrypted;
  const owner = await fixture.createAccount('owner-turns-encryption-on', { encryptionMode: 'plain' });
  await accept(teamOwner, 'teams.members.add', { v: 1, teamId: guestWorkflowTeamId, accountId: accountIdOf(owner),
    role: 'member', historyAccess: 'all_existing' });
  const agent = await createIsolatedFakeClaudeControlShim({
    testDir: join(testDir, `enable-encryption-${availability}`), scenario: 'echo-user-text', captureEnvironmentKeys: [],
    logFullStdin: true, keepLaunchConfigDir: true,
  });
  const machine = await fixture.enrollDaemon(owner, { env: { ...FEATURES, HAPPIER_CLAUDE_PATH: agent.executablePath } });
  const grant = { ...machine.target, level: 'view', accessClass: 'restricted',
    principal: { kind: 'account', accountId: accountIdOf(guest) } } as const;
  expect(await accept(owner, 'machines.access.grant.set', grant)).toMatchObject({ kind: 'saved' });

  const account = await connectAccount(guest);
  const save = async (prompt: string) => {
    const saved = WorkflowDefinitionCreateResultV1Schema.parse(await accept(guest, 'workflow.definition.create', {
      definitionId: randomUUID(), metadata: { title: prompt }, definition: {
        version: 1, inputs: [], defaults: { agentTarget, permissionMode: 'read-only' }, blocks: [{
          kind: 'step', id: 'answer', document: document(prompt), input: [],
          execution: { conversation: { kind: 'fresh' }, connectedServices: account.choice }, result: { kind: 'text' },
        }],
      },
    }));
    return { saved, prompt };
  };
  const afterSwitch = await save(`after-encryption-${randomUUID()}`);
  const { machineId } = machine.target;
  const placement = { executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir } } } as const;
  const finish = async (execute: Execute, surface: 'App' | 'CLI', { saved, prompt }: Awaited<ReturnType<typeof save>>) => {
    const runId = randomUUID();
    const launched = await execute('workflow.run.start', {
      runId, executionTarget: { kind: 'session' },
      source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision },
    }, placement);
    if (!launched.ok) throw new Error(`${surface} guest launch for ${prompt} refused: ${launched.errorCode}`);
    const { run } = WorkflowRunStartResultV1Schema.parse(launched.result);
    expect(run.id).toBe(runId);
    const finished = await execute('workflow.run.wait', {
      runId: run.id, timeoutSeconds: 180, conditions: ['terminal', 'attention'],
    }, placement);
    expect(finished).toMatchObject({ ok: true, result: { observation: 'terminal', run: { state: 'succeeded' } } });
    const history = await execute('workflow.run.invocations.list', { runId: run.id, includeContent: true }, placement);
    if (!history.ok) throw new Error(`${surface} could not read the Workflow answer: ${history.errorCode}`);
    const { invocationDetails } = WorkflowInvocationListResultV1Schema.parse(history.result);
    const step = invocationDetails?.find(row => row.progress.invocationPath.blockId === 'answer');
    expect(step?.progress.result).toMatch(/^FAKE_CLAUDE_ECHO_[\da-f]{16}$/u);
    await waitForFakeClaudeUserText(agent.logPath, text => text.includes(prompt)
      && fakeClaudeEchoResponseText(text) === step?.progress.result);
    const execution = step?.progress.execution;
    if (execution?.kind !== 'session') throw new Error(`${surface} Workflow did not start a Session`);
    return execution.sessionId;
  };
  const registrationPath = resolveMachineRegistrationPath(resolveCliHomeStoragePaths(machine.homeDir).serversDir, machine.cliServerId);
  const readLocalBinding = async () => (await readStoredMachineRegistration(registrationPath))?.installationBindingByMachineId?.[machineId];
  const readHomeBinding = (): string | undefined => {
    const db = new DatabaseSync(join(fixture.server.dataDir, 'happier-server-light.sqlite'), { readOnly: true });
    try {
      const row = db.prepare('SELECT json(installationBinding) AS installationBinding FROM Machine WHERE id = ? AND accountId = ?')
        .get(machineId, accountIdOf(owner));
      return typeof row?.installationBinding === 'string' ? row.installationBinding : undefined;
    } finally { db.close(); }
  };
  expect(Boolean(readHomeBinding())).toBe(false);
  expect(Boolean(await readLocalBinding())).toBe(false);
  const beforeSwitch = await save(`before-encryption-${randomUUID()}`);
  await guest.withPersonActionClient(execute => finish(execute, 'App', beforeSwitch));

  const [{ createElement }, { act }, { AuthProvider, getCurrentAuth }, { Modal, ModalProvider },
    { renderSettingsView }, { AccountEncryptionSettingsSection }, { updateEffectiveHomeViewState },
    { authGetTokenAtEndpoint }, { storage }] = await Promise.all([
    import('react'), import('react-test-renderer'),
    import('../../../../apps/ui/sources/auth/context/AuthContext'),
    import('../../../../apps/ui/sources/modal'),
    import('../../../../apps/ui/sources/dev/testkit/harness/settingsViewHarness'),
    import('../../../../apps/ui/sources/components/settings/account/AccountEncryptionSettingsSection'),
    import('../../../../apps/ui/sources/sync/domains/server/selection/homeViewSelectionState'),
    import('../../../../apps/ui/sources/auth/flows/getToken'),
    import('../../../../apps/ui/sources/sync/domains/state/storage'),
  ]);
  const signIn = await authGetTokenAtEndpoint({
    endpointUrl: fixture.server.baseUrl, serverId: fixture.serverId, serverIdentityId: fixture.serverId,
    expectedAccountId: accountIdOf(owner), requireExistingAccount: true, secret: owner.auth.accountSigningSeed,
  });
  const credentials = { ...signIn,
    secret: Buffer.from(owner.auth.accountSigningSeed).toString('base64url'), custody: 'historical' } as const;
  const convertAccount = async () => {
    const app = await connectUiActionClient({ ...fixture.personActionConnection, credentials, withAccountLifecycle: false });
    try {
      await updateEffectiveHomeViewState(current => ({
        ...current, activeTargetKind: 'server', activeTargetId: app.serverId,
       }), { scope: 'tab' });
      storage.getState().applySettingsLocal({ experiments: true, featureToggles: { 'encryption.accountOptOut': true },
        clientEncryptionRequirementV1: 'follow_account', clientEncryptionRequirementLocalV1: 'follow_account' });
      const restoreFirstUseAnswer = installPersonFirstUseAnswerBoundary();
      const alert = vi.mocked(Modal.alertAsync);
      const alerts: string[] = [];
      alert.mockImplementation(async title => { alerts.push(title); });
      const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
      const recoveryEntry = vi.mocked(Modal.show);
      const show = recoveryEntry.getMockImplementation();
      if (!show) throw new Error('The native confirmation boundary is missing');
      recoveryEntry.mockImplementation(config => {
        const props = config.props;
        if (props && typeof props === 'object' && 'onEntered' in props && typeof props.onEntered === 'function') {
          const onEntered = props.onEntered;
          // The owner types the recovery key when prompted. The App creates the proofs and writes.
          queueMicrotask(() => onEntered({ secret: owner.auth.accountSigningSeed.slice() }));
          return 'recovery-entered';
        }
        return show(config);
      });
      try {
        const screen = await renderSettingsView(createElement(AuthProvider, {
          initialCredentials: credentials,
          children: createElement(ModalProvider, { children: createElement(AccountEncryptionSettingsSection) }),
        }));
        try {
          const switchReady = () => screen.findAllByTestId('settings-account-encryption-mode-switch')
            .find(node => typeof node.props.onValueChange === 'function' && node.props.disabled === false);
          const toggle = await vi.waitFor(() => {
            const control = switchReady();
            expect(control?.props.value).toBe(false);
            return control!.props.onValueChange;
          });
          // Make sure this App can read Account settings through its Action executor before pressing the switch.
          const { createFrontDoorActionExecute } = await import('../../../../apps/ui/sources/sync/ops/actions/frontDoorRuntimeActionExecutor');
          const settings = await createFrontDoorActionExecute()('settings.list', { pageId: 'account' },
            { surface: 'ui', serverId: app.serverId, expectedAccountId: accountIdOf(owner) });
          expect(settings).toMatchObject({ ok: true });
          await act(async () => { await toggle(true); });
          const converted = getCurrentAuth()?.credentials;
          if (!converted) throw new Error('The owner lost their sign-in after the encryption switch');
          const response = await fetchJson<unknown>(new URL(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, fixture.server.baseUrl).href, {
            headers: { Authorization: `Bearer ${converted.token}` },
          });
          expect(response.status).toBe(200);
          const currentness = AccountEncryptionCurrentnessResponseSchema.parse(response.data);
          expect(currentness.mode,
            `The Account did not switch after the App review, with ${confirm.mock.calls.length} native confirmations and alerts: ${alerts.join(', ')}`).toBe('e2ee');
          return { converted, currentness };
        } finally { await screen.unmount(); }
      } finally {
        recoveryEntry.mockImplementation(show);
        confirm.mockRestore();
        restoreFirstUseAnswer();
        restore.push(installPersonFirstUseAnswerBoundary());
      }
    } finally { await app.close(); }
  };

  const rePairWithContentAccess = async ({ converted, currentness }: Awaited<ReturnType<typeof convertAccount>>) => {
    // A Full device that can read content can connect a computer without signing its keys.
    // Use the real provisioning material and terminal claim, with the recovery App closed.
    const { resolveTerminalProvisioningMaterial } = await import('../../../../apps/ui/sources/auth/terminal/resolveProvisioningMaterial');
    const material = await resolveTerminalProvisioningMaterial(converted, currentness);
    if (material.type === 'tokenOnly') throw new Error('The converted Account cannot provision content access');
    const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
    try {
      const pairingCredentials = material.type === 'rotatedContent'
        ? { token: converted.token, rotatedContent: { contentRoot: base64(material.contentRoot), recoveryLocator: base64(material.recoveryLocator) } }
        : { token: converted.token, encryption: {
          publicKey: base64(tweetnacl.box.keyPair.fromSecretKey(material.key).publicKey),
          machineKey: base64(material.key), contentRoot: base64(material.contentRoot),
        } };
      const approve = await loadTerminalEnrollmentApprover();
      const login = await startCliAuthLoginForTerminalConnect({
        testDir: join(testDir, `after-conversion-pairing-${availability}`),
        cliHomeDir: machine.homeDir, serverUrl: fixture.actionServerApiUrl, webappUrl: fixture.server.baseUrl,
        keepMachineId: true, waitForConnectUrlReady: false, env: machine.cliEnv,
      });
      try {
        await approve({ connectUrl: login.connectUrl, canonicalServerUrl: fixture.actionServerApiUrl,
          homeServerIdentityId: fixture.serverId, credentials: pairingCredentials, waitForSuccess: login.waitForSuccess });
      } finally { await login.stop(); }
    } finally {
      material.contentRoot.fill(0);
      if (material.type === 'dataKey') material.key.fill(0);
      else material.recoveryLocator.fill(0);
    }
    expect(Boolean(readHomeBinding())).toBe(false);
    expect(Boolean(await readLocalBinding())).toBe(false);
  };

  let convertedAccount = availability === 'online' ? await convertAccount() : undefined;
  await machine.restart(async () => {
    convertedAccount ??= await convertAccount();
    await rePairWithContentAccess(convertedAccount);
  });
  if (!convertedAccount) throw new Error('The owner did not convert the Account');
  expect(Boolean(readHomeBinding())).toBe(false);
  expect(Boolean(await readLocalBinding())).toBe(false);

  const copiesMatch = async () => {
    const local = await readLocalBinding();
    const home = readHomeBinding();
    return Boolean(local && typeof local === 'object' && 'v' in local && local.v === 1) && home !== undefined
      && createCanonicalJsonSigningInput(local) === createCanonicalJsonSigningInput(JSON.parse(home));
  };
  const recoveryApp = await connectUiActionClient({ ...fixture.personActionConnection, credentials: convertedAccount.converted });
  let deliveryFailure: unknown;
  try {
    try {
      await waitFor(copiesMatch, { timeoutMs: 60_000, context: 'the owner signs and the computer keeps the same installation binding' });
    } catch (error) {
      // Continue through the real request so the regression reports the guest's refusal.
      deliveryFailure = error;
    }
  } finally { await recoveryApp.close(); }

  await machine.restart();
  if (!deliveryFailure) expect(await copiesMatch()).toBe(true);
  const reopenedOwner = await connectUiActionClient({ ...fixture.personActionConnection, credentials: convertedAccount.converted });
  try {
    const approved = await reopenedOwner.executeConfirmed('machines.access.grant.set', grant,
      { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: reopenedOwner.serverId, serverIdentityId: fixture.serverId, actionRequestId: randomUUID() });
    expect(approved).toMatchObject({ ok: true, result: { kind: 'saved' } });
  } finally { await reopenedOwner.close(); }

  const sessionId = await guest.withPersonActionClient(execute => finish(execute, 'App', afterSwitch));
  if (deliveryFailure) throw deliveryFailure;
  if (availability === 'online') {
    const cli = await guest.actionsFromAccountCli();
    await guest.withPersonActionClient(async (execute, compose, openSession) => {
      await finish(async (id, args, context = {}) => {
        if (id !== 'workflow.run.start') return cli.execute(id, args, context);
        const actionContext = { ...context, actionRequestId: randomUUID(), runtimeAccountId: accountIdOf(guest),
          surface: 'cli' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
          serverId: fixture.serverId, serverIdentityId: fixture.serverId };
        const preview = await cli.execute(id, args, actionContext);
        expect(preview).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
        if (preview.ok) throw new Error('Workflow bypassed the guest launch preview');
        const details = preview.details;
        if (!details || typeof details !== 'object' || !('reviewDigest' in details) || typeof details.reviewDigest !== 'string') {
          throw new Error('CLI did not present a Workflow launch confirmation');
        }
        const { bindPresentUserActionConfirmationV1 } = await import('@happier-dev/protocol/actions/executor/approvalReview');
        const confirmed = bindPresentUserActionConfirmationV1(id, args, actionContext, details.reviewDigest);
        return cli.executeReviewed(id, args, confirmed, execute);
      }, 'CLI', afterSwitch);

      const page = await openSession(sessionId);
      try {
        const message = `after-reopen-${randomUUID()}`;
        expect(await compose(sessionId, message)).toMatchObject({ type: 'success' });
        const submitted = await waitForFakeClaudeUserText(agent.logPath, text => text.includes(message));
        const answer = fakeClaudeEchoResponseText(submitted);
        await waitFor(() => page.text().includes(answer), { context: 'the reopened Session receives its reply' });
      } finally { await page.close(); }
    });

    const ownerCli = await owner.actionsFromEnrolledCli(machine);
    const instruction = `owner-run-${randomUUID()}`;
    const started = await ownerCli.execute('execution.run.start', {
      sessionId: null, cwd: machine.workspaceDir, intent: 'agent', backendTarget: agentTarget,
      instructions: instruction, permissionMode: 'read_only', retentionPolicy: 'resumable',
      runClass: 'bounded', ioMode: 'request_response',
    }, placement);
    if (!started.ok) throw new Error(`The owner could not start a Run: ${started.errorCode}`);
    const { runId } = DetachedRunStartResponseSchema.parse(started.result);
    const submitted = await waitForFakeClaudeUserText(agent.logPath, text => text.includes(instruction));
    expect(submitted).toContain(instruction);
    expect(await ownerCli.execute('execution.run.wait', { sessionId: null, runId, timeoutSeconds: 120 }, placement))
      .toMatchObject({ ok: true, result: { ok: true, status: 'succeeded', result: { run: { runId } } } });
  }
});

it.each([
  { accessClass: 'restricted', ownerMode: 'encrypted' },
  { accessClass: 'full', ownerMode: 'encrypted' },
  { accessClass: 'restricted', ownerMode: 'plain' },
] as const)('finishes a pressed encrypted guest Workflow with $accessClass access from a $ownerMode owner', async ({ accessClass, ownerMode }) => {
  const { guest } = people.encrypted;
  const { owner } = people[ownerMode];
  const agentDir = join(testDir, `pressed-${accessClass}-${ownerMode}`);
  await mkdir(agentDir, { recursive: true });
  await writeOpenCodeResponsesBoundary(agentDir, { echo: true });
  const machine = await fixture.enrollDaemon(owner, { env: { ...FEATURES, HAPPIER_OPENCODE_BACKEND_MODE: 'server',
    HAPPIER_OPENCODE_PATH: join(agentDir, process.platform === 'win32' ? 'opencode.cmd' : 'opencode') } });
  expect(await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass,
    principal: { kind: 'account', accountId: accountIdOf(guest) } })).toMatchObject({ kind: 'saved' });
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
        serverUrl: fixture.personActionConnection.addressAnchorUrl, webappUrl: fixture.server.baseUrl,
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
  const connectionId = ProviderConnectionIdSchema.parse(`pc_pressed_${accessClass}_${ownerMode}`);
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
          execution: { conversation: { kind: 'fresh' }, modelSelection: { v: 2, updatedAt: Date.now(), ref: { source: 'account_provider_connection', ...modelRef } } }, result: { kind: 'text' },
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
        const accountCli = await guest.actionsFromAccountCli();
        cliRunId = await finishWorkflow(async (id, args, context = {}) => {
          if (id !== 'workflow.run.start') return accountCli.execute(id, args, context);
          const actionContext = { ...context, actionRequestId: randomUUID(), runtimeAccountId: accountIdOf(guest),
            surface: 'cli' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
            serverId: fixture.serverId, serverIdentityId: fixture.serverId };
          const preview = await accountCli.execute(id, args, actionContext);
          expect(preview).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
          if (preview.ok) throw new Error('Workflow bypassed the guest launch preview');
          const digest = preview.details && (preview.details as Record<string, unknown>).reviewDigest;
          if (typeof digest !== 'string') throw new Error('CLI did not present a Workflow launch confirmation');
          const { bindPresentUserActionConfirmationV1 } = await import('@happier-dev/protocol/actions/executor/approvalReview');
          const confirmed = bindPresentUserActionConfirmationV1(id, args, actionContext, digest);
          return await accountCli.executeReviewed(id, args, confirmed, execute);
        }, 'CLI');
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

it('replays step two of an encrypted Team Run as a reader on a shared computer', async () => {
  const { owner, guest, stranger: readerWithoutComputer } = people.encrypted;
  const outsider = encryptedOutsider;
  const marker = `team-replay-${randomUUID()}`;
  const standIn = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, marker),
    captureEnvironmentKeys: ['ANTHROPIC_API_KEY'], logFullStdin: true, scenario: 'echo-user-text' });
  const pairingOwner = { ...owner, uiCredentials: buildTestAccountCliAuthCredentials({ auth: owner.auth, mode: 'legacy' }) };
  const machine = await fixture.enrollDaemon(pairingOwner, { env: { ...FEATURES, HAPPIER_CLAUDE_PATH: standIn.executablePath } });
  const { machineId } = machine.target;
  const onMachine = { executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir } } } as const;

  const { id: teamId } = TeamCreationResultV1Schema.parse(await accept(owner, 'teams.create', {
    v: 1, name: marker, initialOwnerAccountId: accountIdOf(owner), requestKey: randomUUID(),
  }));
  for (const person of [guest, readerWithoutComputer]) {
    await accept(owner, 'teams.members.add', {
      v: 1, teamId, accountId: accountIdOf(person), role: 'member', historyAccess: 'all_existing',
    });
  }
  await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'full', principal: { kind: 'account', accountId: accountIdOf(guest) },
  });
  expect(await accept(owner, 'machines.access.prepareKeys', machine.target)).toEqual({ kind: 'prepared' });
  const ownerSignIn = await connectAccount(owner);
  const guestSignIn = await connectAccount(guest);
  for (const [person, signIn] of [[owner, ownerSignIn], [guest, guestSignIn]] as const) {
    await accept(person, 'connectedServices.accounts.default.set', {
      account: signIn.ref, agentId: 'claude', makeDefault: true, machineId,
    });
  }

  const saved = WorkflowDefinitionCreateResultV1Schema.parse(await accept(owner, 'workflow.definition.create', {
    definitionId: randomUUID(), metadata: { title: marker }, definition: {
      version: 1, inputs: [], defaults: { agentTarget, permissionMode: 'read-only' }, blocks: [
        { kind: 'code', id: 'proof', code: 'return { proof: "accepted" };', input: [] },
        { kind: 'step', id: 'reply', document: document(marker), input: [],
          execution: { conversation: { kind: 'fresh' } }, result: { kind: 'text' } },
      ],
    },
  }));
  const { definitionId, revision } = saved;
  expect(await owner.executeReviewed('artifact.access.grants.set', {
    artifactId: definitionId, principal: { kind: 'team', teamId }, accessLevel: 'view',
  })).toMatchObject({ ok: true });

  const finish = async (execute: Execute, runId: string, person: Person) => {
    const result = await execute('workflow.run.wait', { runId, timeoutSeconds: 180, conditions: ['terminal', 'attention'] });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { observation: 'terminal', run: {
      id: runId, state: 'succeeded', ownerAccountId: accountIdOf(person),
    } } });
  };
  const sourceRunId = randomUUID();
  await owner.withPersonActionClient(async execute => {
    const started = await execute('workflow.run.start', { runId: sourceRunId, executionTarget: { kind: 'session' },
      source: { kind: 'saved', definitionId, revision, visibleTeamId: teamId } }, onMachine);
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { run: { id: sourceRunId } } });
    await finish(execute, sourceRunId, owner);
  });

  const { definition, occurrence } = await guest.withPersonActionClient(async execute => {
    const opened = await execute('workflow.run.get', { runId: sourceRunId });
    if (!opened.ok) throw new Error(`The Team reader cannot open the source Run: ${JSON.stringify(opened)}`);
    const source = WorkflowRunGetResultV1Schema.parse(opened.result);
    expect(source).toMatchObject({ run: { ownerAccountId: accountIdOf(owner), visibleTeamId: teamId },
      callerAccess: { canEdit: false }, authoredDefinition: { blocks: [{ id: 'proof' }, { id: 'reply', document: { text: marker } }] } });
    const readHistory = await execute('workflow.run.invocations.list', { runId: sourceRunId, includeContent: true });
    if (!readHistory.ok) throw new Error(`The Team reader cannot open the source history: ${JSON.stringify(readHistory)}`);
    const history = WorkflowInvocationListResultV1Schema.parse(readHistory.result);
    const reply = history.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'reply');
    if (!reply) throw new Error('The source reply never ran');
    expect(JSON.stringify(reply.progress.result)).toMatch(/FAKE_CLAUDE_ECHO_[\da-f]{16}/u);

    return { definition: source.authoredDefinition, occurrence: reply };
  });

  const replay = (runId: string) => ({ runId, executionTarget: { kind: 'session' }, source: {
    kind: 'inline', definition, sourceArtifactId: definitionId, replay: {
      runId: sourceRunId, intent: 'from_occurrence', fromOccurrencePath: occurrence.progress.invocationPath,
      sourceAttemptId: occurrence.index.id, targetRevision: revision,
    },
  } });
  const hidden = await outsider.executeAsPerson('workflow.run.get', { runId: sourceRunId });
  expect(hidden).toMatchObject({ ok: false, errorCode: 'run_not_found' });
  expect(await readerWithoutComputer.executeAsPerson('workflow.run.get', { runId: sourceRunId })).toMatchObject({ ok: true });
  for (const refused of [outsider, readerWithoutComputer]) {
    const deniedRunId = randomUUID();
    const denied = await refused.executeAsPerson('workflow.run.start', replay(deniedRunId), onMachine);
    expect(denied, JSON.stringify(denied)).toMatchObject({ ok: false });
    expect(await refused.executeAsPerson('workflow.run.get', { runId: deniedRunId }))
      .toMatchObject({ ok: false, errorCode: 'run_not_found' });
  }

  await guest.withPersonActionClient(async execute => {
    // The test answers the App's confirmation at the native modal boundary;
    // the App's actual approval request and replay still carry the selected occurrence.
    const replayRunId = randomUUID();
    const restarted = await execute('workflow.run.start', replay(replayRunId), onMachine);
    expect(restarted, JSON.stringify(restarted)).toMatchObject({ ok: true, result: { run: { id: replayRunId } } });
    await finish(execute, replayRunId, guest);
    const reopened = await execute('workflow.run.get', { runId: replayRunId });
    expect(reopened).toMatchObject({ ok: true, result: { replay: { sourceRunId, reused: [{ scope: [], blockId: 'proof' }] } } });
  });

  const events = await readFakeClaudeLogEvents(standIn.logPath);
  const launches = events.filter(event => event.type === 'sdk_stdin' && String(event.userText).includes(marker))
    .map(prompt => events.find(event => event.type === 'invocation' && event.invocationId === prompt.invocationId));
  expect(launches.map(launch => launch?.environmentAttestation?.ANTHROPIC_API_KEY?.sha256))
    .toEqual([sha256(ownerSignIn.key), sha256(guestSignIn.key)]);
}, 600_000);

it('finishes a three-Account Workflow with its accepted Preset after the author withdraws access', async () => {
  const { owner: author, guest, stranger: computerOwner } = people.encrypted;
  const marker = `three-account-${randomUUID()}`;
  const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, marker),
    captureEnvironmentKeys: ['ANTHROPIC_API_KEY'], logFullStdin: true, scenario: 'echo-user-text' });
  const machine = await fixture.enrollDaemon(computerOwner, { env: { ...FEATURES, HAPPIER_CLAUDE_PATH: agent.executablePath } });
  const guestSignIn = await connectAccount(guest);
  const computerOwnerSignIn = await connectAccount(computerOwner);
  await accept(computerOwner, 'connectedServices.accounts.default.set', {
    account: computerOwnerSignIn.ref, agentId: 'claude', makeDefault: true, machineId: machine.target.machineId,
  });
  const principal = { kind: 'account', accountId: accountIdOf(guest) } as const;
  expect(await accept(computerOwner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'full', principal })).toMatchObject({ kind: 'saved' });
  expect(await accept(computerOwner, 'machines.access.prepareKeys', machine.target)).toEqual({ kind: 'prepared' });

  const share = async (artifactId: string) => {
    const result = await author.executeReviewed('artifact.access.grants.set', { artifactId, principal, accessLevel: 'view' });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  };
  const { roleId } = RoleActionOutputSchemasV1['roles.create'].parse(await accept(author, 'roles.create', {
    role: { ...BUILT_IN_ROLES_V1.scout, name: marker, workspaceWrites: 'deny',
      instructions: roleInstructionsFromTextV1('Read the evidence without changing the workspace.') },
  }));
  await share(roleId);
  // This Preset contributes a Role. It leaves the Agent choice to the Workflow or Action.
  const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: randomUUID(), name: marker,
    startsAs: { kind: 'role', roleId }, createdAt: Date.now(), updatedAt: Date.now() });
  await accept(author, 'launch_profiles.create', { profile: preset, expectedRevision: 'absent' });
  const published = await author.executeReviewed('launch_profiles.publish', { profileId: preset.id });
  if (!published.ok) throw new Error(`Preset publication refused: ${published.errorCode}`);
  const { artifactId } = LaunchProfileArtifactReferenceV1Schema.parse(published.result);
  await share(artifactId);

  const literal = <T>(value: T) => ({ kind: 'literal', value });
  const startRun = (id: string, selection: Readonly<Record<string, unknown>> = {}) => ({
    kind: 'action', id, actionId: EXECUTION_RUN_START_ACTION_ID_V1, input: {
      sessionId: literal(null), cwd: literal(machine.workspaceDir), intent: literal('agent'),
      connectedServices: literal(guestSignIn.choice), permissionMode: literal('read_only'),
      instructions: literal(`${marker}-${id}`), retentionPolicy: literal('resumable'), runClass: literal('bounded'),
      ioMode: literal('request_response'), waitForCompletion: literal(true), ...selection,
    },
  });
  const { definitionId, revision } = WorkflowDefinitionCreateResultV1Schema.parse(await accept(author, 'workflow.definition.create', {
    definitionId: randomUUID(), metadata: { title: marker }, definition: {
      version: 1, inputs: [], defaults: { agentTarget }, blocks: [
        startRun('control'),
        { kind: 'wait', id: 'withdrawal', document: document('Continue after the Preset grant changes') },
        startRun('default-agent', { presetId: literal(preset.id), roleId: literal(roleId), retentionPolicy: literal('ephemeral') }),
        startRun('preset-role', { presetId: literal(preset.id), backendTarget: literal(agentTarget), retentionPolicy: literal('ephemeral') }),
      ],
    },
  }));
  await share(definitionId);
  // Read the shared sources through their ordinary owners before the recipient opens them.
  await accept(author, 'workflow.definition.get', { definitionId });
  await accept(author, 'roles.get', { roleId });
  await accept(author, 'launch_profiles.read', { id: preset.id });

  const { machineId } = machine.target;
  const project = { machineId, directory: machine.workspaceDir };
  const onMachine = { executionRunTargetMachineId: machineId, externalActionTarget: { kind: 'machine', machineId, project } } as const;
  const start = (execute: Execute, runId: string) => execute('workflow.run.start', {
    runId, source: { kind: 'saved', definitionId, revision }, executionTarget: { kind: 'session' },
  }, onMachine);
  const runId = randomUUID();
  const invocations = async (execute: Execute) => {
    const history = await execute('workflow.run.invocations.list', { runId, includeContent: true });
    if (!history.ok) throw new Error(`Cannot read Workflow history: ${history.errorCode}`);
    return WorkflowInvocationListResultV1Schema.parse(history.result).invocationDetails ?? [];
  };
  const wait = (execute: Execute) => execute('workflow.run.wait', { runId, timeoutSeconds: 180, conditions: ['terminal', 'attention'] });
  const assertStarted = async (step: Awaited<ReturnType<typeof invocations>>[number] | undefined, id: string) => {
    const started = DetachedRunStartResponseSchema.parse(step?.progress.result);
    expect(started.wait).toMatchObject({ ok: true, status: 'succeeded', result: { run: { runId: started.runId } } });
    const text = `${marker}-${id}`;
    await waitForFakeClaudeUserText(agent.logPath, prompt => prompt.includes(text));
    const events = await readFakeClaudeLogEvents(agent.logPath);
    const prompt = events.find(event => event.type === 'sdk_stdin' && String(event.userText).includes(text));
    const launch = events.find(event => event.type === 'invocation' && event.invocationId === prompt?.invocationId);
    expect(launch?.environmentAttestation?.ANTHROPIC_API_KEY).toMatchObject({ sha256: sha256(guestSignIn.key) });
  };
  const gate = await guest.withPersonActionClient(async execute => {
    const visible = await execute('launch_profiles.read', { id: preset.id });
    expect(visible, JSON.stringify(visible)).toMatchObject({
      ok: true, result: { status: 'present', profile: { name: preset.name }, location: { kind: 'artifact', artifactId } },
    });
    const accepted = await start(execute, runId);
    expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true, result: { run: { id: runId } } });
    const paused = await wait(execute);
    const rows = await invocations(execute);
    expect(paused, JSON.stringify(rows.map(row => row.progress.reason))).toMatchObject({
      ok: true, result: { observation: 'needs_attention', run: { id: runId } },
    });
    await assertStarted(rows.find(row => row.progress.invocationPath.blockId === 'control'), 'control');
    const waiting = rows.find(row => row.progress.invocationPath.blockId === 'withdrawal');
    if (!waiting) throw new Error('The Workflow did not reach its Wait');
    return waiting.index;
  });

  expect(await author.executeReviewed('artifact.access.grants.remove', { artifactId, principal }))
    .toMatchObject({ ok: true, result: { artifactId, changed: true } });

  await guest.withPersonActionClient(async execute => {
    const continued = await execute('workflow.run.invocations.complete_review', {
      runId, invocation: { recordId: gate.id }, expectedContentRevision: gate.contentRevision, mode: 'use_result',
    });
    expect(continued, JSON.stringify(continued)).toMatchObject({ ok: true });
    const observed = await wait(execute);
    const rows = await invocations(execute);
    expect(observed, JSON.stringify(rows.map(row => ({ blockId: row.progress.invocationPath.blockId, reason: row.progress.reason })))).toMatchObject({
      ok: true, result: { observation: 'terminal', run: { id: runId, state: 'succeeded' } },
    });
    for (const id of ['default-agent', 'preset-role']) {
      await assertStarted(rows.find(row => row.progress.invocationPath.blockId === id), id);
    }
    const reopened = await execute('workflow.run.get', { runId });
    expect(reopened).toMatchObject({ ok: true, result: { run: { id: runId, state: 'succeeded' } } });

    const refusedRunId = randomUUID();
    const refused = await start(execute, refusedRunId);
    expect(refused, JSON.stringify(refused)).toMatchObject({
      ok: false, errorCode: 'profile_launch_unavailable', effectAttempted: false, details: { profileId: preset.id },
    });
    expect(await execute('workflow.run.get', { runId: refusedRunId })).toMatchObject({ ok: false });
  });
  for (const other of [author, computerOwner]) {
    expect(await other.executeAsPerson('workflow.run.get', { runId })).toMatchObject({ ok: false });
  }
});

it.each([
  { mode: 'plain', recovery: 'fresh_agent', signIn: 'kept' },
  { mode: 'encrypted', recovery: 'fresh_agent', signIn: 'kept' },
  { mode: 'plain', recovery: 'fresh_agent', signIn: 'deleted' },
  { mode: 'plain', recovery: 'same_conversation', signIn: 'own' },
  { mode: 'encrypted', recovery: 'same_conversation', signIn: 'own' },
  { mode: 'plain', recovery: 'fresh_agent', signIn: 'pool' },
  { mode: 'encrypted', recovery: 'fresh_agent', signIn: 'pool' },
  { mode: 'encrypted', recovery: 'fresh_agent', signIn: 'held-pool' },
  { mode: 'encrypted', recovery: 'same_conversation', signIn: 'pool' },
  { mode: 'encrypted', recovery: 'same_conversation', signIn: 'moved-pool' },
] as const)("retries a later interrupted Workflow step ($mode, $recovery, $signIn)", async ({ mode, recovery, signIn }) => {
  const { owner, guest, stranger } = people[mode];
  const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, `guest-exit-${mode}-${signIn}-${recovery}`),
    captureEnvironmentKeys: ['ANTHROPIC_API_KEY'], logFullStdin: true, scenario: 'echo-user-text', keepLaunchConfigDir: true });
  const runnerSignIns = Object.fromEntries(Object.keys(process.env).filter(name => /^(?:ANTHROPIC|CLAUDE)/u.test(name)).map(name => [name, undefined]));
  const deletesSession = signIn === 'deleted';
  const machine = await fixture.enrollDaemon(deletesSession ? guest : owner,
    { env: { ...runnerSignIns, ...FEATURES, HAPPIER_CLAUDE_PATH: agent.executablePath } });
  if (!deletesSession) {
    expect(await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'full',
      principal: { kind: 'account', accountId: accountIdOf(guest) } })).toMatchObject({ kind: 'saved' });
    if (mode === 'encrypted') expect(await accept(owner, 'machines.access.prepareKeys', machine.target)).toEqual({ kind: 'prepared' });
  }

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
      ...(recovery === 'same_conversation' ? { continueSameConversation: { kind: 'available' } } : {}),
    });
    return recoveryAvailability;
  };
  const modelSelection = { v: 1 as const, updatedAt: Date.now(), ref: {
    agentTargetKey: buildBackendTargetKeyV2(agentTarget), providerConnectionId: null, modelId: 'claude-haiku-4-5',
  } };
  const credential = mode === 'encrypted' || signIn !== 'kept' ? await connectAccount(guest) : undefined;
  let connectedServices = credential?.choice;
  const usesPool = signIn === 'pool' || signIn === 'held-pool' || signIn === 'moved-pool';
  const nextCredential = usesPool ? await connectAccount(guest) : undefined;
  let movePool: (() => Promise<void>) | undefined;
  if (usesPool && credential && nextCredential) {
    const group = { service: SERVICE, groupId: randomUUID() };
    const poolAction = async (path: string, value: unknown) => {
      const result = await fetchJson<unknown>(`${fixture.server.baseUrl}/v4/connect/qualified/${path}`, { method: 'POST',
        headers: { Authorization: `Bearer ${guest.credentials.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(value) });
      expect(result.status, JSON.stringify(result.data)).toBe(200);
      const parsed = QualifiedConnectedAccountGroupResponseV4Schema.parse(result.data);
      return parsed.group;
    };
    const revision = (pool: Awaited<ReturnType<typeof poolAction>>) => ({
      expectedGeneration: pool.generation, expectedIncarnation: pool.incarnation,
      expectedRuntimeStateRevision: pool.runtimeStateRevision,
    });
    let pool = await poolAction('groups', { service: SERVICE, group: { groupId: group.groupId } });
    pool = await poolAction('group/members', { group, connectedAccountId: credential.ref.accountId, ...revision(pool) });
    pool = await poolAction('group/members', { group, connectedAccountId: nextCredential.ref.accountId, ...revision(pool) });
    pool = await poolAction('group/active-account', { group, connectedAccountId: credential.ref.accountId, ...revision(pool) });
    movePool = async () => {
      await poolAction('group/active-account', { group, connectedAccountId: nextCredential.ref.accountId, ...revision(pool) });
    };
    connectedServices = onAccount({ source: 'connected', selection: 'group', groupId: group.groupId });
  }
  const retriesOnCurrentPoolMember = usesPool && recovery === 'fresh_agent';
  const starter = signIn === 'own' ? await fixture.enrollDaemon(guest) : undefined;
  const word = `guest-exit-${randomUUID()}`;
  const retryWord = `guest-retry-${randomUUID()}`;
  const followUpWord = `follow-up-${randomUUID()}`;
  const { exact, pid, sessionId, settledWait } = await guest.withPersonActionClient(async execute => {
    const { run } = WorkflowRunStartResultV1Schema.parse(await act(execute, 'workflow.run.start', {
      runId: randomUUID(), executionTarget: { kind: 'session' }, source: { kind: 'inline', definition: {
        version: 1, inputs: [], defaults: { ...(!deletesSession ? { agentTarget } : {}), permissionMode: 'read-only' }, blocks: [
        deletesSession ? { kind: 'action', id: 'before-exit', actionId: 'machines.list', input: {} }
          : { kind: 'wait', id: 'expired', waitEndsAt: new Date(Date.now() - 60_000).toISOString(), document: document('Prior question') },
        ...(retriesOnCurrentPoolMember ? [{
          kind: 'step', id: 'seed', document: document('Set up the conversation'), input: [],
          execution: { conversation: { kind: 'fresh' }, modelSelection, connectedServices }, result: { kind: 'text' },
        }] : []), {
          kind: 'step', id: 'exits', document: document(`${word} lsl 400 20 100 `), input: [],
          execution: retriesOnCurrentPoolMember
            ? { conversation: { kind: 'from_step', producer: { blockId: 'seed', scope: { kind: 'current' } } }, modelSelection, connectedServices }
            : { conversation: { kind: 'fresh' }, ...(connectedServices ? { connectedServices } : {}),
              ...(deletesSession ? { agentTarget, modelSelection } : {}) },
          result: { kind: 'text' },
        }, ...(deletesSession ? [{
          kind: 'step', id: 'follow-up', document: document(followUpWord), input: [],
          execution: { conversation: { kind: 'from_step', producer: { blockId: 'exits', scope: { kind: 'current' } } },
            agentTarget, modelSelection, connectedServices },
          result: { kind: 'text' },
        }] : []), ...(signIn === 'held-pool' && nextCredential ? [{
          kind: 'step', id: 'later', document: document('Use the separately selected account'), input: [],
          execution: { conversation: { kind: 'fresh' }, modelSelection, connectedServices: nextCredential.choice },
          result: { kind: 'text' },
        }] : [])],
      } },
    }));
    await waitFor(async () => {
      const current = await loadRun(execute, run.id);
      if (['failed', 'needs_attention', 'interrupted'].includes(current.state)) {
        throw new Error(JSON.stringify((await loadInvocations(execute, run.id))
          .map(({ progress }) => ({ step: progress.invocationPath.blockId, reason: progress.reason }))));
      }
      return (await readFakeClaudeLogEvents(agent.logPath))
        .some(event => event.type === 'sdk_stdin' && String(event.userText).includes(word));
    }, { timeoutMs: 65_000, context: 'the later step receives its prompt' });
    const events = await readFakeClaudeLogEvents(agent.logPath);
    const input = events.find(event => event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(word));
    const launched = events.find(event => event.type === 'invocation' && event.invocationId === input?.invocationId);
    if (usesPool) expect(launched?.environmentAttestation?.ANTHROPIC_API_KEY?.sha256).toBe(sha256(credential!.key));
    const pid = launched?.pid;
    if (typeof pid !== 'number') throw new Error('Missing fixture Agent process');
    const invocations = await loadInvocations(execute, run.id);
    const settledWait = invocations.find(row => row.progress.invocationPath.blockId === (deletesSession ? 'before-exit' : 'expired'));
    if (!settledWait) throw new Error('Missing prior step in Run History');
    expect(settledWait).toMatchObject(deletesSession ? { index: { lifecycle: 'completed' } }
      : { index: { lifecycle: 'skipped' }, progress: { reason: { code: 'wait_expired' } } });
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
    if (mode === 'encrypted' && signIn === 'kept') {
      // The Claude process ended, but its Session host can still be open. Stop it through the same command a person uses.
      if (await hasLiveMarker()) await act(execute, 'session.stop', { sessionId });
      await waitFor(async () => !(await hasLiveMarker()),
        { timeoutMs: 180_000, context: 'the stopped step Session retires its live marker' });
      await requireComputerRecovery(exact);
      await machine.restart();
      expect((await loadRun(execute, exact.runId)).state).toBe('interrupted');
      expect(await hasLiveMarker()).toBe(false);
    }
    if (retriesOnCurrentPoolMember || signIn === 'moved-pool') await movePool?.();
    await requireComputerRecovery(exact);
    if (deletesSession) {
      if (await hasLiveMarker()) await act(execute, 'session.stop', { sessionId });
      await waitFor(async () => !(await hasLiveMarker()),
        { timeoutMs: 180_000, context: 'the stopped step Session retires its live marker' });
      await act(execute, 'session.delete', { sessionId });
      const recoveryAvailability = await requireComputerRecovery(exact);
      expect(recoveryAvailability?.continueSameConversation).toMatchObject({ kind: 'unavailable' });
      expect(recoveryAvailability?.reattach).toMatchObject({ kind: 'unavailable' });
    }
    const interrupted = await loadRun(execute, exact.runId);
    const input = { runId: interrupted.id, expectedRevision: interrupted.revision,
      invocation: { recordId: exact.invocationId }, causalInvocationIds: [exact.invocationId], conversation: recovery,
      input: { kind: 'replacement', value: { document: document(retryWord), input: [] } } };
    if (starter) {
      const settled = await runCliJson({ testDir, cliHomeDir: starter.homeDir, label: `guest-retry-${mode}`,
        serverUrl: fixture.actionServerApiUrl, webappUrl: fixture.server.baseUrl, env: starter.cliEnv,
        launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
        args: ['workflow', 'run', 'invocations', 'retry', '--input-json', JSON.stringify(input), '--json'], acceptedExitCodes: [1] });
      expect(settled, JSON.stringify(settled)).toMatchObject({ ok: true });
    } else {
      await act(execute, 'workflow.run.invocations.retry', input);
    }
    const settled = await act(execute, 'workflow.run.wait', {
      runId: exact.runId, timeoutSeconds: 180, conditions: ['terminal', 'attention'],
    });
    const retryRows = await loadInvocations(execute, exact.runId);
    if (mode === 'encrypted' && signIn === 'pool' && recovery === 'fresh_agent') {
      expect(settled).toMatchObject({ observation: 'needs_attention', run: { state: 'interrupted' } });
      expect(retryRows).toContainEqual(expect.objectContaining({ progress: expect.objectContaining({
        invocationPath: expect.objectContaining({ blockId: 'exits' }),
        reason: expect.objectContaining({ code: 'encryption_material_unavailable' }),
      }) }));
      expect((await readFakeClaudeLogEvents(agent.logPath)).some(event =>
        event.type === 'sdk_stdin' && String(event.userText).includes(retryWord))).toBe(false);
      return;
    }
    expect(settled, JSON.stringify(retryRows.map(row => ({
      blockId: row.progress.invocationPath.blockId, reason: row.progress.reason,
    })))).toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
    const sent = await waitForFakeClaudeUserText(agent.logPath, text => text.includes(retryWord));
    const afterRetry = await loadInvocations(execute, exact.runId);
    const expiredWaits = afterRetry.filter(row => row.progress.invocationPath.blockId === settledWait.progress.invocationPath.blockId);
    expect(expiredWaits.map(({ index, progress }) => ({ index, progress }))).toEqual([
      { index: settledWait.index, progress: settledWait.progress },
    ]);
    expect(JSON.stringify(afterRetry)).toContain(fakeClaudeEchoResponseText(sent));
    const retryEvents = await readFakeClaudeLogEvents(agent.logPath);
    const retryInputs = retryEvents.filter(event =>
      event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(retryWord));
    expect(retryInputs).toHaveLength(1);
    const retried = afterRetry.find(row => row.progress.invocationPath.blockId === 'exits' && row.index.lifecycle === 'completed');
    const execution = retried?.progress.execution;
    if (execution?.kind !== 'session') throw new Error('The retry did not record its Session');
    if (recovery === 'same_conversation') expect(execution.sessionId).toBe(sessionId);
    if (deletesSession) {
      expect(execution.sessionId).not.toBe(sessionId);
      expect(afterRetry.find(row => row.progress.invocationPath.blockId === 'follow-up')).toMatchObject({
        index: { lifecycle: 'completed' }, progress: { execution: { kind: 'session', sessionId: execution.sessionId } },
      });
      expect(retryEvents.some(event => event.type === 'sdk_stdin' && String(event.userText).includes(followUpWord))).toBe(true);
    }
    if (deletesSession || retriesOnCurrentPoolMember || signIn === 'moved-pool') {
      const invoke = retryEvents.find(event =>
        event.type === 'invocation' && event.invocationId === retryInputs[0]?.invocationId);
      if (deletesSession || retriesOnCurrentPoolMember) {
        expect(execution.sessionId).not.toBe(sessionId);
        expect(invoke?.argv).toContain(modelSelection.ref.modelId);
      }
      const payer = retriesOnCurrentPoolMember ? nextCredential! : credential!;
      expect(invoke?.environmentAttestation?.ANTHROPIC_API_KEY?.sha256).toBe(sha256(payer.key));
    }
  });
});

const workflowGuidanceCases = [
  ...modes.map(mode => ({ mode, label: mode, guidance: undefined })),
  ...[false, true].map(guidance => ({ mode: 'encrypted' as const, label: `encrypted guidance ${guidance}`, guidance })),
];
it.each(workflowGuidanceCases)("runs a guest's Workflow on a shared computer ($label)", async ({ mode, guidance }) => {
  const { owner, guest, stranger } = people[mode];
  if (guidance !== undefined) {
    const { baseUrl } = fixture.server;
    for (const [person, selected] of [[guest, guidance], [owner, !guidance]] as const) {
      const { token, accountSigningSeed: secret } = person.auth;
      await upsertEncryptedAccountSettingsV2({ baseUrl, token, secret,
        writePolicy: await readEncryptedAccountWritePolicy({ baseUrl, token }),
        settings: { codingPromptBehaviorV1: { v: 1, visualSuggestions: selected, responseOptions: selected ? 'agent' : 'disabled' } },
      });
    }
  }
  const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, `agent-${mode}-${guidance ?? 'default'}`),
    captureEnvironmentKeys: ['ANTHROPIC_API_KEY'], logFullStdin: true, scenario: 'echo-user-text', keepLaunchConfigDir: true,
    captureStartupInstructions: guidance !== undefined });
  // The sign-ins of whoever runs this test must not reach the fake Agent.
  const runnerSignIns = Object.fromEntries(Object.keys(process.env).filter(name => /^(?:ANTHROPIC|CLAUDE)/u.test(name)).map(name => [name, undefined]));
  const machine = await fixture.enrollDaemon(owner, { env: { ...runnerSignIns, ...FEATURES, HAPPIER_CLAUDE_PATH: agent.executablePath } });
  expect(await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'full',
    principal: { kind: 'account', accountId: accountIdOf(guest) } })).toMatchObject({ kind: 'saved' });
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
  if (guidance !== undefined) {
    const events = await readFakeClaudeLogEvents(agent.logPath);
    const input = events.find(event => event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(first));
    expect(input?.invocationId).toBeTypeOf('string');
    const invocation = events.find(event => event.type === 'invocation' && event.invocationId === input?.invocationId);
    expect(invocation?.pid).toBeTypeOf('number');
    const prompt = events.find(event => event.type === 'startup_instructions' && event.pid === invocation?.pid)?.text;
    if (typeof prompt !== 'string') throw new Error('Missing instructions at Workflow step native Agent open');
    expect(prompt.includes('Show a chart for a trend')).toBe(guidance);
    expect(prompt.includes('<options>')).toBe(guidance);
    return;
  }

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
      for (const [blocked, reason] of [[step('pool', pool, fresh, onAccount({ source: 'connected', selection: 'group', groupId: 'pool' })), 'connected_account_not_lendable'],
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
  expect(await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass,
    principal: { kind: 'account', accountId: accountIdOf(guest) } })).toMatchObject({ kind: 'saved' });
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

it.each([
  ...modes.map(mode => ({ mode, delivery: 'default', source: 'App' }) as const),
  { mode: 'plain', delivery: 'enqueue', source: 'App' } as const,
  { mode: 'plain', delivery: 'send_now', source: 'App' } as const,
  { mode: 'encrypted', delivery: 'default', source: 'CLI' } as const,
])('finishes a guest Workflow that asks their running Session on a Restricted computer ($mode, $delivery, $source)', async ({ mode, delivery, source }) => {
  const { guest, machine, agent, act, namedAccount, askedFor, database } = await guestSchedules(`restricted-ask-${mode}-${delivery}-${source}`, mode, 'restricted');
  database.close();

  await guest.withPersonActionClient(async (execute, _compose, openSession) => {
    const warmUp = `ready-${randomUUID()}`;
    const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId,
      await execute('session.spawn_new', {
        executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget, permissionMode: 'default', approvalProfileId: null, connectedServices: namedAccount.choice,
        terminal: { mode: 'plain' }, initialInput: { text: warmUp },
      }));
    if (!started.ok) throw new Error(`Session start refused: ${JSON.stringify(started)}`);
    const session = SessionSpawnNewActionResultV1Schema.parse(started.result);
    if (session.type !== 'success') throw new Error(`Session start: ${JSON.stringify(session)}`);
    const { sessionId } = session;
    expect(storedSession(sessionId).accountId).toBe(accountIdOf(guest));

    const page = await openSession(sessionId);
    onTestFinished(page.close);
    const ready = fakeClaudeEchoResponseText(await waitForFakeClaudeUserText(agent.logPath, text => text.includes(warmUp)));
    await waitFor(() => page.text().includes(ready), { context: 'the guest Session receives its warm-up reply' });

    const ask = `Please answer ${randomUUID()}`;
    let start = execute;
    if (source === 'CLI') {
      const cli = await guest.actionsFromAccountCli();
      const present = createCliActionApprovalPresenter({
        actionId: 'workflow.run.start', json: false, envelopeKind: 'workflow.run.start', approve: true,
      });
      start = (actionId, input, context) => cli.executeWithApproval(actionId, input, present, context);
    }
    const { run } = WorkflowRunStartResultV1Schema.parse(await act(start, 'workflow.run.start', {
      runId: randomUUID(), metadata: { title: 'Ask a running Session' },
      source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {}, blocks: [{
        kind: 'action', id: 'ask', actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
        input: {
          sessionId: { kind: 'literal', value: sessionId },
          message: { kind: 'literal', value: ask },
          reply: { kind: 'literal', value: 'wait' },
          ...(delivery !== 'default' ? { requestedAction: { kind: 'literal', value: { v: 1, kind: delivery } } } : {}),
        },
      }] } },
    }));
    const settled = await execute('workflow.run.wait', {
      runId: run.id, timeoutSeconds: 180, conditions: ['terminal', 'attention'],
    });
    const details = WorkflowInvocationListResultV1Schema.parse(await act(execute, 'workflow.run.invocations.list', {
      runId: run.id, includeContent: true,
    }));
    const step = details.invocationDetails?.find(({ progress }) => progress.invocationPath.blockId === 'ask');
    const received = await askedFor(ask);
    expect(settled, JSON.stringify({
      reason: step?.progress.reason,
      agentReceivedInput: received.length > 0,
      sessionShowsReply: received.some(({ prompt }) => page.text().includes(fakeClaudeEchoResponseText(prompt))),
    })).toMatchObject({
      ok: true, result: { observation: 'terminal', run: {
        id: run.id, state: 'succeeded', ownerAccountId: accountIdOf(guest), machineId: machine.target.machineId,
      } },
    });
    const answer = fakeClaudeEchoResponseText(await waitForFakeClaudeUserText(agent.logPath, text => text.includes(ask)));
    expect(step?.index).toMatchObject({ lifecycle: 'completed' });
    expect(JSON.stringify(step?.progress.result)).toContain(answer);
    await waitFor(() => page.text().includes(answer), { context: 'the same guest Session shows the Workflow reply' });
  });
}, 600_000);

it('applies the Team fixed quiet setting to both leaves of a Full encrypted kept schedule', async () => {
  const { owner } = people.encrypted;
  const { guest, machine, act, namedAccount, step, askedFor, makeDue, database } = await guestSchedules('full-team-quiet-proof');
  const cloneUrl = 'https://github.com/example/full-team-quiet.git';
  const repository = {
    provider: { id: GITHUB_SCM_HOSTING_PROVIDER_ID, kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
    repository: { nameWithOwner: 'example/full-team-quiet', cloneUrl },
    protocol: 'https',
  };
  const sessionPrompt = `full-team-quiet-session-${randomUUID()}`;
  const runPrompt = `full-team-quiet-run-${randomUUID()}`;
  try {
    const { id: teamId } = TeamCreationResultV1Schema.parse(await accept(owner, 'teams.create', {
      v: 1, name: 'Full kept quiet Team', initialOwnerAccountId: accountIdOf(owner), requestKey: randomUUID(),
    }));
    const joinTeam = async () => TeamMembershipAdmissionV1Schema.parse(await accept(owner, 'teams.members.add', {
      v: 1, teamId, accountId: accountIdOf(guest), role: 'member', historyAccess: 'all_existing',
    }));
    const membership = await joinTeam();
    const source = ProjectSourcesReadOutputV1Schema.parse(await accept(owner, 'projects.sources.create', {
      serverId: fixture.serverId, name: 'Full kept quiet Project', requestKey: randomUUID(), owner: { kind: 'team', teamId }, repository,
    }));
    if (!source.ok) throw new Error(source.error);
    await accept(guest, 'settings.set', { anchor: 'coordination.helperQuietReport', value: { afterMinutes: 2 } });
    await accept(owner, 'settings.set', { anchor: 'coordination.helperQuietReport', value: { afterMinutes: 3 } });
    let expectedRevision = 0;
    async function setTeamQuiet(afterMinutes: number | null) {
      const updated = TeamSummaryV1Schema.parse(await accept(owner, 'teams.policy.set', {
        v: 1, teamId, managedFixedSetting: { settingId: 'coordinationHelperQuietReport', expectedRevision,
          ...(afterMinutes === null ? { mode: 'member_choice' } : { mode: 'fixed', value: { afterMinutes } }) },
      }));
      expect(updated.policy.managedDefaultsRevision).toBe(expectedRevision + 1);
      expectedRevision += 1;
    }
    await setTeamQuiet(5);

    await initGitRepo({ repoDir: machine.workspaceDir });
    execGit(machine.workspaceDir, ['remote', 'add', 'origin', cloneUrl]);
    const openedResult = await guest.executeReviewed('projects.open', {
      ...machine.target, materialization: { kind: 'attach' },
      source: { kind: 'source', id: source.source.id, revision: source.source.revision, selector: repository, checkoutPath: machine.workspaceDir },
    }, { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId },
      presentUserConfirmation: { actionId: 'projects.open' } }, guest.executeAsPerson);
    if (!openedResult.ok) throw new Error(`Project open refused: ${JSON.stringify(openedResult)}`);
    const opened = OpenProjectResultV1Schema.parse(openedResult.result);
    if (opened.kind !== 'opened') throw new Error(`Project open: ${opened.kind}`);
    expect(opened.facts?.source).toMatchObject({ sourceId: source.source.id });

    const runStep = step('run-leaf', runPrompt, namedAccount.choice);
    const heldSessionPrompt = `full-team-held-session-${randomUUID()}`;
    const pause = { kind: 'wait', id: 'pause', document: document('Keep the accepted choice across a restart') };
    const save = async (execute: Execute, withBackground: boolean) => {
      const saved = WorkflowTriggerWriteResultV1Schema.parse(await act(execute, 'workflow.trigger.add', {
        project: { machineId: machine.target.machineId, directory: opened.directory, workspaceRefId: opened.workspace.workspaceId },
        target: { kind: 'inline', definition: {
          version: 1, inputs: [], defaults: { agentTarget, permissionMode: 'read-only' },
          roles: [{ roleId: 'helper', name: 'Helper', instructions: [],
            engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) }, runsAs: { kind: 'background_run', intent: 'task' } }],
          blocks: withBackground ? [step('session-leaf', sessionPrompt, namedAccount.choice),
            { ...runStep, execution: { ...runStep.execution, roleId: 'helper' } }, pause]
            : [step('session-leaf', heldSessionPrompt, namedAccount.choice)],
        } },
        trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'cron', scheduleExpr: '0 0 1 1 *', everyMs: null, timezone: 'UTC' } },
      }));
      if (!saved.triggerId) throw new Error('The saved schedule has no trigger');
      return { automationId: saved.set.automationId, triggerId: saved.triggerId };
    };
    const [mixed, sessionOnly] = await guest.withPersonActionClient(async execute =>
      [await save(execute, true), await save(execute, false)]);
    await machine.restart();
    const runs = (automationId: string) => database.prepare(
      'SELECT "id", "state", "errorCode", "errorMessage" FROM "AutomationRun" WHERE "automationId" = ?',
    ).all(automationId);
    const due = async (saved: typeof mixed) => {
      const previous = new Set(runs(saved.automationId).map(row => row.id));
      await makeDue(saved.triggerId);
      let runId: string | undefined;
      await waitFor(() => {
        const id = runs(saved.automationId).find(row => !previous.has(row.id))?.id;
        runId = typeof id === 'string' ? id : undefined;
        return runId !== undefined;
      }, { timeoutMs: 60_000, intervalMs: 1_000, context: 'the Home creates the due occurrence' });
      if (!runId) throw new Error('The Home did not create an occurrence');
      return runId;
    };
    const assertChoice = async (execute: Execute, runId: string, expected: object, withBackground: boolean) => {
      const { acceptedContext } = WorkflowRunGetResultV1Schema.parse(await act(execute, 'workflow.run.get', { runId }));
      const leaf = (blockId: string) => acceptedContext.materializedLeaves.find(row => row.blockId === blockId)?.selection.helperQuietReport;
      expect(leaf('session-leaf')).toMatchObject(expected);
      if (withBackground) expect(leaf('run-leaf')).toMatchObject(expected);
    };
    const waitForAccepted = async (execute: Execute, automationId: string, runId: string) => {
      await waitFor(async () => {
        const page = WorkflowRunListResultV1Schema.parse(await act(execute, 'workflow.run.list', { automationId }));
        return page.runs.some(run => run.id === runId);
      }, { timeoutMs: 60_000, intervalMs: 1_000, failFast: true, context: 'the due start shows in the App' });
    };
    const atPause = async (execute: Execute, runId: string, expected: object) => {
      await waitForAccepted(execute, mixed.automationId, runId);
      expect(await act(execute, 'workflow.run.wait', { runId, timeoutSeconds: 180, conditions: ['attention', 'terminal'] }))
        .toMatchObject({ observation: 'needs_attention' });
      await assertChoice(execute, runId, expected, true);
      const { invocationDetails = [] } = WorkflowInvocationListResultV1Schema.parse(
        await act(execute, 'workflow.run.invocations.list', { runId, includeContent: true }));
      const invocation = (blockId: string) => invocationDetails.find(row => row.progress.invocationPath.blockId === blockId);
      expect(invocation('session-leaf')?.progress.execution).toMatchObject({ kind: 'session' });
      expect(invocation('run-leaf')?.progress.execution).toMatchObject({ kind: 'detached_run',
        runtimeSelection: { helperQuietReport: expected } });
      const gate = invocation('pause');
      if (!gate) throw new Error('The Workflow never reached its pause');
      return gate;
    };
    const finish = async (execute: Execute, runId: string, expected: object) => {
      const gate = await atPause(execute, runId, expected);
      await act(execute, 'workflow.run.invocations.complete_review', { runId, invocation: { recordId: gate.index.id },
        expectedContentRevision: gate.index.contentRevision, mode: 'use_result' });
      expect(await act(execute, 'workflow.run.wait', { runId, timeoutSeconds: 180, conditions: ['terminal'] }))
        .toMatchObject({ observation: 'terminal', run: { id: runId, state: 'succeeded' } });
      await assertChoice(execute, runId, expected, true);
    };
    const teamChoice = (afterMinutes: number) => ({ source: 'team', value: { afterMinutes } });
    const savedChoice = { source: 'member', value: { afterMinutes: 2 } };

    const first = await due(mixed);
    await guest.withPersonActionClient(async execute => { await atPause(execute, first, teamChoice(5)); });
    await setTeamQuiet(7);
    await machine.restart();
    await guest.withPersonActionClient(execute => finish(execute, first, teamChoice(5)));
    const second = await due(mixed);
    await guest.withPersonActionClient(execute => finish(execute, second, teamChoice(7)));
    await setTeamQuiet(null);
    await accept(guest, 'settings.set', { anchor: 'coordination.helperQuietReport', value: { afterMinutes: 11 } });
    const third = await due(mixed);
    await guest.withPersonActionClient(execute => finish(execute, third, savedChoice));

    await accept(owner, 'teams.members.remove', { v: 1, teamId, membershipId: membership.id });
    const sessionRun = await due(sessionOnly);
    await guest.withPersonActionClient(async execute => {
      await waitForAccepted(execute, sessionOnly.automationId, sessionRun);
      expect(await act(execute, 'workflow.run.wait', { runId: sessionRun, timeoutSeconds: 180, conditions: ['terminal'] }))
        .toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
      await assertChoice(execute, sessionRun, { status: 'unavailable', source: 'team' }, false);
    });
    expect(await askedFor(heldSessionPrompt)).toHaveLength(1);
    const refused = await due(mixed);
    await expect.poll(() => runs(mixed.automationId).find(row => row.id === refused),
      { timeout: 60_000, interval: 1_000 }).toMatchObject({ state: 'failed', errorCode: 'target_unavailable', errorMessage: null });
    expect(await askedFor(sessionPrompt)).toHaveLength(3);
    expect(await askedFor(runPrompt)).toHaveLength(3);

    await joinTeam();
    const recovered = await due(mixed);
    await guest.withPersonActionClient(execute => finish(execute, recovered, savedChoice));

    await accept(owner, 'machines.access.grant.remove', { ...machine.target, principal: { kind: 'account', accountId: accountIdOf(guest) } });
    const withdrawn = await due(mixed);
    await expect.poll(() => runs(mixed.automationId).find(row => row.id === withdrawn),
      { timeout: 60_000, interval: 1_000 }).toMatchObject({ state: 'failed', errorCode: 'permission_denied', errorMessage: null });
    expect(await askedFor(sessionPrompt)).toHaveLength(4);
    expect(await askedFor(runPrompt)).toHaveLength(4);
  } finally { database.close(); }
}, 900_000);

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
    });
    // Each App client owns the active sync connection; sign in as the other Account after the guest disconnects.
    expect(await owner.executeAsPerson('workflow.run.get', { runId })).toMatchObject({ ok: false });
    expect((await filesContaining(machine.homeDir, keys)).filter(path => path.endsWith('.log'))).toEqual([]);
  } finally { database.close(); }
}, 600_000);

it('cancels the original reply when its Agent withdraws the question in an unrelated turn', async () => {
  const account = people.encrypted.owner;
  const agent = await createIsolatedFakeClaudeControlShim({
    testDir: join(testDir, 'agent-withdraw'),
    captureEnvironmentKeys: [],
    logFullStdin: true,
  });
  const machine = await fixture.enrollDaemon(account, { env: { ...FEATURES, HAPPIER_CLAUDE_PATH: agent.executablePath } });
  const { sessionId } = await fixture.assertKnownGoodSessionControl(account, machine, { permissionMode: 'default' });
  const execute = await fixture.resolveSessionControlExecute(account, machine);
  const mcp = (marker: string, input: unknown) =>
    'SESSION_MCP_ACTION_JSON:' + JSON.stringify({ requestId: marker, actionId: 'session.needs_you.raise', input });
  const mcpResult = async (marker: string) => {
    let result: unknown;
    await waitFor(async () => {
      const row = (await readFakeClaudeLogEvents(agent.logPath)).find(
        event => event.type === 'session_mcp_action_result' && event.requestId === marker,
      );
      if (!row) return false;
      result = row.result;
      return true;
    }, { timeoutMs: 65_000, context: `Agent Action ${marker}` });
    const parsed = ActionExecuteResultSchema.parse(result);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed));
    return SessionNeedsYouRaiseOutputV1Schema.parse(parsed.result);
  };
  const questionMarker = `ask-${randomUUID()}`;
  const send = (message: string, reply: 'wait' | 'none') =>
    execute('session.message.send', { sessionId, message, reply, ...(reply === 'wait' ? { timeoutSeconds: 30 } : {}) },
      { defaultSessionId: sessionId, presentUserConfirmation: { actionId: 'session.message.send' } });
  const originalReply = send(mcp(questionMarker, {
    sessionId, mode: 'wait', type: 'decision', lasting: false, title: 'Release',
    questions: [{ id: 'release', type: 'text', prompt: 'Which release?' }],
  }), 'wait').then(result => ({ result }), (error: unknown) => ({ error }));
  const db = new DatabaseSync(join(fixture.server.dataDir, 'happier-server-light.sqlite'));
  const latestTurn = db.prepare('SELECT latestTurnStatus, latestTurnId FROM Session WHERE id = ?');
  const session = () => latestTurn.get(sessionId);
  try {
    const raised = await mcpResult(questionMarker);
    if ('withdrawn' in raised) throw new Error('The question was not created');
    await waitFor(async () => session()?.latestTurnStatus === 'waiting',
      { timeoutMs: 65_000, context: 'the original turn is waiting' });
    const waitingTurnId = session()?.latestTurnId;
    if (typeof waitingTurnId !== 'string') throw new Error('The waiting turn has no identity');
    const findOriginal = db.prepare(`SELECT localId FROM SessionPendingMessage
      WHERE sessionId = ? AND json_extract(replyProgress, '$.acceptedTurnId') = ?
      UNION SELECT localId FROM SessionMessage WHERE sessionId = ? AND acceptedTurnId = ?
        AND replyDisposition IS NOT NULL`);
    const original = findOriginal.get(sessionId, waitingTurnId, sessionId, waitingTurnId);
    const originalLocalId = original?.localId;
    if (typeof originalLocalId !== 'string') throw new Error('The original input has no reply custody');
    const readProgress = db.prepare(`SELECT COALESCE(
      (SELECT json(replyProgress) FROM SessionPendingMessage WHERE sessionId = ? AND localId = ?),
      (SELECT json(replyProgress) FROM SessionMessage WHERE sessionId = ? AND localId = ?)
    ) AS progress`);
    const progress = () => {
      const row = readProgress.get(sessionId, originalLocalId, sessionId, originalLocalId);
      if (typeof row?.progress !== 'string') throw new Error('The original input has no reply progress');
      return JSON.parse(row.progress) as { acceptedTurnId: string; outcome?: { kind: string } };
    };
    expect(progress()).toMatchObject({ acceptedTurnId: waitingTurnId });
    expect(progress().outcome).toBeUndefined();
    const withdrawMarker = `withdraw-${randomUUID()}`;
    const unrelated = await send(mcp(withdrawMarker, {
      sessionId, requestId: raised.requestId, withdraw: 'Obsolete question',
    }), 'none');
    expect(unrelated.ok, JSON.stringify(unrelated)).toBe(true);
    expect(await mcpResult(withdrawMarker)).toMatchObject({ withdrawn: true, requestId: raised.requestId });
    await waitFor(() => {
      const latest = session();
      return latest?.latestTurnId !== waitingTurnId && latest?.latestTurnStatus === 'completed';
    }, { timeoutMs: 65_000, context: 'the unrelated turn that withdrew the question completes' });
    const turn = db.prepare('SELECT status FROM SessionTurn WHERE sessionId = ? AND turnId = ?').get(sessionId, waitingTurnId);
    expect({ turn, reply: progress() }).toMatchObject({
      turn: { status: 'cancelled' }, reply: { outcome: { kind: 'cancelled' } },
    });
  } finally {
    db.close();
    await originalReply;
  }
}, 240_000);

it('uses the Plain guest sign-in when a message reopens a kept Workflow child after the Run settles', async () => {
  const { guest, machine, act, namedAccount, keysOf, signedInWith, schedule, database, makeDue } =
    await guestSchedules('plain-child-reopen', 'plain', 'restricted');
  const first = `Workflow starts the guest Session ${randomUUID()}`;
  const later = `The guest returns after the Run ${randomUUID()}`;
  try {
    const saved = await guest.withPersonActionClient(execute => schedule(execute, [{
      kind: 'action', id: 'start', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, input: {
        title: { kind: 'literal', value: first },
        executionTarget: { kind: 'literal', value: machine.target },
        agentTarget: { kind: 'literal', value: agentTarget },
        directory: { kind: 'literal', value: { kind: 'path', path: machine.workspaceDir } },
        connectedServices: { kind: 'literal', value: namedAccount.choice },
      },
    }]));
    await makeDue(saved.triggerId);
    await guest.withPersonActionClient(async (execute, compose) => {
      const accountAction = async (actionId: ActionId, input: unknown) => {
        const result = await execute(actionId, input);
        if (!result.ok) throw new Error(`${actionId} refused: ${result.errorCode}`);
        return result.result;
      };
      let runId: string | undefined;
      await waitFor(async () => {
        const page = await accountAction('workflow.run.list', { automationId: saved.automationId });
        runId = WorkflowRunListResultV1Schema.parse(page).runs[0]?.id;
        return runId !== undefined;
      }, { timeoutMs: 60_000, intervalMs: 1_000, failFast: true, context: 'the kept schedule starts' });
      if (!runId) throw new Error('The kept schedule did not start');
      const finished = await accountAction('workflow.run.wait', { runId, conditions: ['terminal', 'attention'], timeoutSeconds: 180 });
      const { invocationDetails } = WorkflowInvocationListResultV1Schema.parse(
        await act(execute, 'workflow.run.invocations.list', { runId, includeContent: true }));
      const launch = invocationDetails?.find(({ progress }) => progress.invocationPath.blockId === 'start');
      const reason = launch?.progress.reason;
      expect(finished, JSON.stringify({ code: reason?.code, phase: reason?.failureCause?.phase,
        errorCode: reason?.failureCause?.errorCode })).toMatchObject({
        observation: 'terminal', run: { id: runId, state: 'succeeded' },
      });
      const child = SessionSpawnNewActionResultV1Schema.parse(launch?.progress.result);
      if (child.type !== 'success') throw new Error(`The Create Session step returned ${child.type}`);
      const expectGuestSignIn = async (text: string) => {
        await waitFor(async () => (await keysOf(text)).length > 0,
          { timeoutMs: 65_000, context: 'Claude receives the guest message' });
        expect(await keysOf(text)).toEqual(signedInWith(namedAccount));
      };
      const isChildActive = async () => (await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, child.sessionId)).active;
      await waitFor(isChildActive, { timeoutMs: 65_000, context: 'the Workflow child is active' });
      expect(await compose(child.sessionId, first)).toMatchObject({ type: 'success' });
      await expectGuestSignIn(first);
      await act(execute, 'session.stop', { sessionId: child.sessionId });
      await waitFor(async () => !await isChildActive(),
        { timeoutMs: 65_000, context: 'the Workflow child has stopped' });
      expect(await compose(child.sessionId, later)).toMatchObject({ type: 'success' });
      await expectGuestSignIn(later);
    }, { confirmation: 'direct' });
  } finally { database.close(); }
}, 600_000);

it.each(modes)('replies to chat from a kept guest Workflow on a Restricted computer (%s)', async mode => {
  const { guest, machine, act, step, agent, namedAccount, database } =
    await guestSchedules(`restricted-chat-${mode}`, mode, 'restricted');
  let socket: WebSocket | undefined;
  const acknowledged = new Set<string>();
  const channelDir = join(testDir, `restricted-chat-${mode}`);
  await mkdir(channelDir, { recursive: true });
  const transport = await startChannelTransportBoundary({
    testDir: channelDir,
    connected(connection) {
      socket = connection;
      connection.on('message', bytes => {
        const { envelope_id } = JSON.parse(String(bytes));
        if (typeof envelope_id === 'string') acknowledged.add(envelope_id);
      });
      connection.send(JSON.stringify({ type: 'hello', connection_info: { app_id: 'A1' } }));
    },
    respond(request) {
      const url = new URL(request.path, `https://${request.host}`);
      switch (url.pathname) {
        case '/api/auth.test': return { ok: true, team_id: 'T1', user_id: 'U0', bot_id: 'B1', user: 'journey-bot' };
        case '/api/bots.info': return { ok: true, bot: { id: 'B1', user_id: 'U0', app_id: 'A1', name: 'journey-bot' } };
        case '/api/apps.connections.open': return { ok: true, url: 'wss://socket.slack.com/journey' };
        case '/api/conversations.info': return { ok: true, channel: { id: 'C1', name: 'journey', is_im: false,
          is_mpim: false, is_private: false, is_archived: false } };
        case '/api/users.info': return { ok: true, user: { id: url.searchParams.get('user'), team_id: 'T1',
          is_bot: false, deleted: false, name: 'journey-sender' } };
        case '/api/chat.postMessage': return { ok: true, channel: 'C1', ts: '1700000001.000001' };
        default: throw new Error(`Unexpected Slack operation ${request.method} ${url.pathname}`);
      }
    },
  });
  const definition = (prompt: string, wait: boolean) => ({
    version: 1, inputs: [{ name: 'text', valueType: 'string', required: true }],
    defaults: { agentTarget, permissionMode: 'read-only' },
    blocks: [{ ...step('answer', prompt, namedAccount.choice), input: [{ kind: 'input', name: 'text' }] },
      ...(wait ? [{ kind: 'wait', id: 'pause', document: document('Continue after the lent computer restarts') }] : [])],
    finalOutput: { kind: 'result', producer: { blockId: 'answer' }, path: [] },
  });
  const project = { machineId: machine.target.machineId, directory: machine.workspaceDir };
  const firstPrompt = `First saved Workflow ${randomUUID()}`;
  const secondPrompt = `Edited Workflow ${randomUUID()}`;
  const ref = { service: { pluginId: 'happier.channel.slack', localId: 'slack-bot' }, accountId: randomUUID() };

  async function sendMessage(text: string) {
    await waitFor(() => socket?.readyState === 1, { context: 'the guest’s Slack connection opens' });
    if (!socket) throw new Error('The guest’s Slack connection did not open');
    const envelopeId = randomUUID();
    const timestamp = (Date.now() / 1000).toFixed(3);
    socket.send(JSON.stringify({ type: 'events_api', envelope_id: envelopeId, payload: {
      type: 'event_callback', team_id: 'T1', api_app_id: 'A1', event_id: randomUUID(), event: {
        type: 'message', channel: 'C1', channel_type: 'channel', user: 'U1', text, ts: timestamp,
      },
    } }));
    await waitFor(() => acknowledged.has(envelopeId), { context: 'Slack acknowledges the actual incoming message' });
    return timestamp;
  }

  function replies(thread: string) {
    return transport.requests().filter(request => request.method === 'POST' && request.path === '/api/chat.postMessage')
      .map(request => JSON.parse(request.body)).filter(body => body.thread_ts === thread);
  }

  async function readPlacement(execute: Execute, definitionId: string) {
    const { sets } = WorkflowTriggerListResultV1Schema.parse(await act(execute, 'workflow.trigger.list', { workflow: definitionId }));
    const saved = sets.find(set => set.automationId === definitionId);
    if (!saved) throw new Error('The saved Workflow has no Runs on placement');
    return saved;
  }

  try {
    const saved = await guest.withPersonActionClient(async execute => {
      const definitionMetadata = { title: 'Guest Slack Workflow' };
      const workflow = WorkflowDefinitionCreateResultV1Schema.parse(await act(execute, 'workflow.definition.create', {
        definitionId: randomUUID(), metadata: definitionMetadata, definition: definition(firstPrompt, true),
        schedule: { project, triggers: [] },
      }));
      const placement = await readPlacement(execute, workflow.definitionId);
      expect(placement).toMatchObject({ enabled: false, triggers: [] });
      const { set } = WorkflowTriggerWriteResultV1Schema.parse(await act(execute, 'workflow.trigger.update', {
        automationId: placement.automationId, expectedRevision: placement.revision,
        patch: { enabled: true, approvalProfileChoice: null },
      }));
      expect(set).toMatchObject({ automationId: workflow.definitionId, enabled: true, triggers: [] });
      return { workflow, set };
    });

    // The guest’s own event host has the Account content root. The lent computer uses only its kept-start grant.
    const eventHostHome = join(channelDir, 'event-host');
    const pairedHome = mode === 'encrypted' ? await pairRecoveryMachineFixture({
      homeUrl: fixture.actionServerApiUrl, cliHome: eventHostHome, accountId: accountIdOf(guest),
      recoverySeed: guest.auth.accountSigningSeed,
      login: async (args, stdin) => {
        const login = await runCliJson({ testDir: channelDir, cliHomeDir: eventHostHome, label: 'slack-host-recovery',
          serverUrl: fixture.personActionConnection.addressAnchorUrl, webappUrl: fixture.server.baseUrl, env: { NODE_OPTIONS: fixture.sourceOptions },
          launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true }, args: [...args, '--json'], stdin, acceptedExitCodes: [1] });
        if (!login.ok) throw new Error(`Guest event host recovery refused: ${JSON.stringify(login.error)}`);
        return login.data;
      },
    }) : undefined;
    const eventHost = await fixture.enrollDaemon(guest, {
      ...(pairedHome ? { pairedHome: { homeDir: eventHostHome, ...pairedHome } } : {}),
      env: { ...FEATURES, ...transport.env, NODE_OPTIONS: `${fixture.sourceOptions} ${transport.env.NODE_OPTIONS}`,
        ...(pairedHome ? { HAPPIER_SERVER_URL: fixture.personActionConnection.addressAnchorUrl } : {}) },
    });
    const http = { Authorization: `Bearer ${guest.credentials.token}` };
    const { mode: accountMode, accountScopedWriteV2At } = AccountEncryptionCurrentnessResponseSchema.parse((await fetchJson<unknown>(
      new URL(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, fixture.server.baseUrl).href, { headers: http })).data);
    const metadata = { displayName: 'Journey Slack bot', scopes: [], providerIdentity: { accountId: ref.accountId } };
    const authenticationModeId = 'bot-tokens';
    const payload = projectQualifiedConnectedAccountCredentialPlaintextV1({ ref, authenticationModeId,
      payload: { v: 1, values: { botToken: 'xoxb-journey-test', appToken: 'xapp-journey-test' } }, metadata, now: Date.now() });
    const content = sealQualifiedConnectedAccountContentEnvelope(accountMode === 'plain' ? { kind: 'credential', accountMode, payload, randomBytes }
      : { kind: 'credential', accountMode, material: { type: 'dataKey', machineKey: guest.auth.accountMachineKey,
        contentRoot: deriveAccountContentRootV2(guest.auth.accountSigningSeed) }, payload, randomBytes,
        writePolicy: admitAccountWritePolicy({ mode: accountMode, accountScopedWriteV2At: accountScopedWriteV2At ?? null }) });
    const imported = await fetchJson<unknown>(`${fixture.server.baseUrl}/v4/connect/qualified/credential`, { method: 'POST',
      headers: { ...http, 'Content-Type': 'application/json' },
      body: JSON.stringify(QualifiedConnectedAccountCredentialMutationV4Schema.parse({ ref, authenticationModeId, content, metadata,
        expectedCredentialRevision: null, directExportContract: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 })) });
    expect(imported.status, JSON.stringify(imported.data)).toBe(200);
    QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(imported.data);

    const { machineId } = eventHost.target;
    const ui = await connectUiPersonActionClient({ ...fixture.personActionConnection,
      accountSecret: guest.auth.accountSigningSeed, ...(mode === 'plain' ? { accountEncryptionMode: 'plain' } : {}) });
    let providerSelection: ReturnType<typeof PluginTargetedContributionSelectionV1Schema.parse> | undefined;
    try {
      await waitFor(async () => {
        if (!ui.isMachineActive(machineId)) return false;
        const projection = await readUiTargetedPluginProjection(machineId, { pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, serverId: ui.serverId });
        if (!projection.supported || !('targetedContributions' in projection)) return false;
        const { target, points } = projection.targetedContributions;
        const setup = points.flatMap(point => point.protocols.flatMap(protocol => protocol.contributions
          .filter(contribution => contribution.contributor.pluginId === ref.service.pluginId)
          .flatMap(contribution => contribution.operations))).find(operation => operation.role === 'setup');
        if (!setup) return false;
        providerSelection = PluginTargetedContributionSelectionV1Schema.parse({
          target: { pluginId: target.pluginId, sourceCustody: target.sourceCustody }, point: setup.point,
          contributor: { pluginId: setup.contributor.pluginId, contributionId: setup.contributor.contributionId,
            sourceCustody: setup.contributor.sourceCustody },
        });
        return true;
      }, { timeoutMs: 60_000, context: 'the guest’s event host admits Slack setup' });
    } finally { await ui.close(); }

    const cli = await guest.actionsFromEnrolledCli(eventHost);
    const invoke = async (localId: string, input: unknown) => {
      const result = await cli.executeReviewed('action.invoke', { action: { pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId }, input }, {
        presentUserConfirmation: { actionId: 'action.invoke' },
        externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: eventHost.workspaceDir } },
      });
      if (!result.ok) throw new Error(`Channel setup ${localId} refused: ${result.errorCode}`);
      return result.result;
    };
    const connection = ConversationConnectionCreateResultV1Schema.parse(await invoke(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionCreate,
      { providerSelection, providerSetupInput: { credentialRef: ref }, credentialRef: ref, selectedTransport: 'socket' }));
    if (connection.kind !== 'created') throw new Error(`Slack connection refused: ${connection.kind}`);
    const connections = ConversationConnectionListResultV1Schema.parse(await invoke(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionList, {}));
    const current = connections.connections.find(item => item.connectionId === connection.connectionId);
    if (!current) throw new Error('The new Slack connection is missing from the guest’s Account');
    const resolved = ConversationBindingResolveResultV1Schema.parse(await invoke(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingResolve,
      { kind: 'endpoint', connectionId: connection.connectionId, expectedConnectionRevision: current.revision, query: 'C1' }));
    if (resolved.kind !== 'endpointCandidates' || !resolved.candidates[0]) throw new Error(`Slack lookup refused: ${resolved.kind}`);
    const { kind, audience, id } = resolved.candidates[0];
    const binding = ConversationBindingCreateResultV1Schema.parse(await invoke(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingCreate,
      { connectionId: connection.connectionId, expectedConnectionRevision: current.revision,
        endpointSelection: { query: 'C1', selected: { kind, audience, id } },
        principalSelection: { query: 'U1', selected: [{ id: 'slack:T1:user:U1', kind: 'human' }] },
        target: { kind: 'automation', automationId: saved.set.automationId, policy: { resultDelivery: 'finalResult' } },
        inputMode: 'allAllowedMessages', enabled: true }));
    expect(binding, 'Save the message binding to the kept guest Workflow').toMatchObject({ kind: 'created' });

    const readReply = async (prompt: string, alreadySeen?: string) => {
      const message = `Incoming Slack message ${randomUUID()}`;
      // There is no guest App connected during ingestion or the initial step.
      const thread = await sendMessage(message);
      const sent = await waitForFakeClaudeUserText(agent.logPath, text => text.includes(message));
      expect(sent).toContain(prompt);
      const answer = fakeClaudeEchoResponseText(sent);
      const runId = await guest.withPersonActionClient(async execute => {
        const accountAction = async (actionId: ActionId, input: unknown) => {
          const result = await execute(actionId, input);
          if (!result.ok) throw new Error(`${actionId} refused: ${result.errorCode}`);
          return result.result;
        };
        let runId: string | undefined;
        await waitFor(async () => {
          const page = await accountAction('workflow.run.list', { automationId: saved.set.automationId });
          runId = WorkflowRunListResultV1Schema.parse(page).runs.find(run => run.id !== alreadySeen)?.id;
          return runId !== undefined;
        }, { context: 'the Slack message admits a new guest Workflow Run' });
        if (!runId) throw new Error('The Slack message did not admit its guest Workflow Run');
        const wait = (conditions: readonly string[]) => accountAction('workflow.run.wait', { runId, conditions, timeoutSeconds: 180 });
        if (!alreadySeen) {
          expect(await wait(['attention', 'terminal'])).toMatchObject({ observation: 'needs_attention' });
          const { invocationDetails } = WorkflowInvocationListResultV1Schema.parse(
            await act(execute, 'workflow.run.invocations.list', { runId, includeContent: true }));
          const gate = invocationDetails?.find(row => row.progress.invocationPath.blockId === 'pause');
          if (!gate) throw new Error('The guest Workflow did not reach its wait step');
          expect(replies(thread)).toEqual([]);
          await machine.restart();
          await act(execute, 'workflow.run.invocations.complete_review', { runId, invocation: { recordId: gate.index.id },
            expectedContentRevision: gate.index.contentRevision, mode: 'use_result' });
        }
        expect(await wait(['terminal', 'attention'])).toMatchObject({ observation: 'terminal', run: { id: runId, state: 'succeeded' } });
        const { result } = WorkflowRunGetResultV1Schema.parse(await act(execute, 'workflow.run.get', { runId }));
        expect(result).toBe(answer);
        return runId;
      });
      await waitFor(() => replies(thread).length > 0, { context: 'Slack receives the Workflow result on the original message thread' });
      expect(replies(thread)).toEqual([expect.objectContaining({ text: answer, channel: 'C1' })]);
      return runId;
    };
    const first = await readReply(firstPrompt);
    await guest.withPersonActionClient(async execute => {
      const { definitionId, revision, metadata } = saved.workflow;
      await act(execute, 'workflow.definition.update', {
        definitionId, expectedRevision: revision, metadata, definition: definition(secondPrompt, false),
      });
      const placement = await readPlacement(execute, definitionId);
      await act(execute, 'workflow.trigger.update', {
        automationId: placement.automationId, expectedRevision: placement.revision,
        patch: { target: { kind: 'workflow', ref: definitionId } },
      });
    });
    expect(await readReply(secondPrompt, first)).not.toBe(first);
  } finally {
    database.close();
    await transport.stop();
  }
}, 600_000);

it.skipIf(process.platform === 'win32')("reopens startup failures from a Full guest's own ACP Agent Workflow", async () => {
  const { owner, guest } = people.encrypted;
  const own = await createOwnAcpAgent(join(testDir, 'pressed-own-agent'));
  const machine = await fixture.enrollDaemon(owner, { env: FEATURES });
  expect(await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'full', principal: { kind: 'account', accountId: accountIdOf(guest) },
  })).toMatchObject({ kind: 'saved' });
  expect(await accept(owner, 'machines.access.prepareKeys', machine.target)).toEqual({ kind: 'prepared' });

  const { machineId } = machine.target;
  const onMachine = { executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir } } } as const;
  const configured = own.backend('guest', { t: 'literal', v: 'fixture-key' });
  const denied = join(machine.workspaceDir, 'not-executable.sh');
  const exited = join(machine.workspaceDir, 'exit-before-initialize.sh');
  await writeFile(denied, '#!/bin/sh\nexit 0\n', { mode: 0o600 });
  await writeFile(exited, '#!/bin/sh\nexit 23\n', { mode: 0o700 });

  await guest.withPersonActionClient(async execute => {
    const act = async (actionId: ActionId, input: unknown) => {
      const result = await execute(actionId, input, onMachine);
      if (!result.ok) throw new Error(`${actionId} refused: ${JSON.stringify(result)}`);
      return result.result;
    };
    const { definitionId, revision } = WorkflowDefinitionCreateResultV1Schema.parse(await act('workflow.definition.create', {
      definitionId: randomUUID(), metadata: { title: 'Own ACP startup' }, definition: {
        version: 1, inputs: [], defaults: { agentTarget: own.target, permissionMode: 'read-only' }, blocks: [{
          kind: 'step', id: 'answer', document: document('Give one answer.'), input: [],
          execution: { conversation: { kind: 'fresh' } },
          result: { kind: 'text' },
        }],
      },
    }));
    const start = (directory = machine.workspaceDir) => execute('workflow.run.start', {
      runId: randomUUID(), executionTarget: { kind: 'session' }, source: { kind: 'saved', definitionId, revision },
    }, { ...onMachine, externalActionTarget: { ...onMachine.externalActionTarget, project: { machineId, directory } } });
    const runWith = async (launch = configured.backend.launch) => {
      await act('agents.acp.backends.upsert', { backend: { ...configured.backend, launch } });
      const result = await start();
      if (!result.ok) throw new Error(`Workflow start refused: ${JSON.stringify(result)}`);
      const { run } = WorkflowRunStartResultV1Schema.parse(result.result);
      const outcome = await act('workflow.run.wait', { runId: run.id, timeoutSeconds: 120, conditions: ['terminal', 'attention'] });
      const { invocationDetails } = WorkflowInvocationListResultV1Schema.parse(await act(
        'workflow.run.invocations.list', { runId: run.id, includeContent: true },
      ));
      return { outcome, reason: invocationDetails?.find(row => row.progress.invocationPath.blockId === 'answer')?.progress.reason };
    };

    const control = await runWith();
    expect(control.outcome, JSON.stringify(control.reason)).toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
    expect(await own.starts()).toEqual(['guest fixture-key']);

    for (const command of [join(machine.workspaceDir, 'missing-agent'), denied]) {
      const refused = await runWith({ kind: 'command', command, args: [] });
      expect(refused.outcome).toMatchObject({ observation: 'needs_attention', run: { state: 'failed' } });
      expect(refused.reason).toMatchObject({ code: 'agent_cli_missing' });
    }
    const earlyExit = await runWith({ kind: 'command', command: exited, args: [] });
    expect(earlyExit.outcome).toMatchObject({ observation: 'needs_attention', run: { state: 'interrupted' } });
    expect.soft(earlyExit.reason).toMatchObject({
      code: 'agent_startup_transport_failed', message: expect.stringMatching(/exit code:? 23/iu),
    });

    await act('agents.acp.backends.upsert', configured);
    expect(await start(join(machine.workspaceDir, 'missing-folder'))).toMatchObject({
      ok: false, errorCode: 'target_unavailable', effectAttempted: false, details: { reason: 'workspace_unavailable' },
    });
    expect(await own.starts()).toEqual(['guest fixture-key']);
  });
}, 600_000);

it("runs an encrypted guest's schedule with their own Agent and its saved key on somebody else's computer, also after both changed", async () => {
  const { owner, guest } = people.encrypted;
  const own = await createOwnAcpAgent(join(testDir, 'own-agent'));
  const machine = await fixture.enrollDaemon(owner, { env: FEATURES });
  expect(await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'full',
    principal: { kind: 'account', accountId: accountIdOf(guest) } })).toMatchObject({ kind: 'saved' });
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
  expect(await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'full', principal })).toMatchObject({ kind: 'saved' });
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

it("explains a withdrawn Preset when the recipient reopens a shared Workflow on a third Account's Full computer", async () => {
  const [{ connectUiSignedInActionClient, pressUiWorkflowStart }, { BUILT_IN_ROLES_V1 }, { RoleActionOutputSchemasV1 }] = await Promise.all([
    import('@happier-tests/ui-action-client'),
    import('@happier-dev/protocol/prompts/roles/builtInRolesV1'),
    import('@happier-dev/protocol/prompts/roles/roleActionsV1'),
  ]);
  const { owner, guest, stranger: computerOwner } = people.encrypted;
  const machine = await fixture.enrollDaemon(computerOwner, { env: FEATURES });
  await setUsername(fixture.server.baseUrl, owner.credentials.token, 'withdrawn_preset_owner');
  await setUsername(fixture.server.baseUrl, guest.credentials.token, 'withdrawn_preset_guest');
  await addFriend(fixture.server.baseUrl, owner.credentials.token, accountIdOf(guest));
  await addFriend(fixture.server.baseUrl, guest.credentials.token, accountIdOf(owner));
  const principal = { kind: 'account', accountId: accountIdOf(guest) } as const;
  expect(await accept(computerOwner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'full', principal })).toMatchObject({ kind: 'saved' });
  expect(await accept(computerOwner, 'machines.access.prepareKeys', machine.target)).toEqual({ kind: 'prepared' });

  const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: randomUUID(), name: 'Shared Workflow Preset',
    preferredAgentTargetKey: buildBackendTargetKeyV2(agentTarget), createdAt: Date.now(), updatedAt: Date.now() });
  await accept(owner, 'launch_profiles.create', { profile, expectedRevision: 'absent' });
  const published = await owner.executeReviewed('launch_profiles.publish', { profileId: profile.id });
  if (!published.ok) throw new Error(`Preset publication refused: ${published.errorCode}`);
  const { artifactId } = LaunchProfileArtifactReferenceV1Schema.parse(published.result);
  const { roleId } = RoleActionOutputSchemasV1['roles.create'].parse(await accept(owner, 'roles.create', {
    role: { ...BUILT_IN_ROLES_V1.builder, name: 'Shared Workflow Role' },
  }));
  const { definitionId } = WorkflowDefinitionCreateResultV1Schema.parse(await accept(owner, 'workflow.definition.create', {
    definitionId: randomUUID(), metadata: { title: 'Workflow for a shared Preset' },
    definition: { version: 1, inputs: [], defaults: { profileId: profile.id, roleId }, blocks: [{
      kind: 'step', id: 'guest-work', document: document('Do one thing.'), input: [],
      execution: { conversation: { kind: 'fresh' } }, result: { kind: 'text' },
    }] },
  }));
  for (const id of [artifactId, roleId, definitionId]) {
    expect(await owner.executeReviewed('artifact.access.grants.set', { artifactId: id, principal, accessLevel: 'view' }))
      .toMatchObject({ ok: true });
  }
  // Existing artifact reads prepare the encrypted recipient envelopes.
  await accept(owner, 'workflow.definition.get', { definitionId });
  await accept(owner, 'roles.get', { roleId });
  await accept(owner, 'launch_profiles.read', { id: profile.id });
  expect(await guest.execute('roles.get', { roleId })).toMatchObject({ ok: true, result: { roleId } });

  const ui = await connectUiSignedInActionClient({ ...fixture.personActionConnection, accountSecret: guest.auth.accountSigningSeed });
  try {
    const machineId = machine.target.machineId;
    await waitFor(() => ui.isAccountReady() && ui.isMachineActive(machineId), { context: 'the recipient’s Full computer' });
    // The recipient opened their Presets before the owner withdrew the share.
    expect(await ui.openSessionPresetCatalog(profile.id)).toBe(profile.name);
    // Withdrawing from the owner's App would replace the guest's App connection in this process.
    const withdrawal = await fetchJson<unknown>(`${fixture.server.baseUrl}/v1/artifacts/${artifactId}/access/grants`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${owner.credentials.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ artifactId, principal }),
    });
    expect(withdrawal.status).toBe(200);
    expect(ArtifactAccessGrantMutationResponseV1Schema.parse(withdrawal.data)).toMatchObject({ artifactId, changed: true });
    const reopened = await ui.execute('workflow.definition.get', { definitionId }, { serverId: ui.serverId, authority: 'present_user',
      surface: 'ui', actionCaller: { kind: 'host' } });
    if (!reopened.ok) throw new Error(`Workflow reopen refused: ${reopened.errorCode}`);
    const { definition } = WorkflowDefinitionGetResultV1Schema.parse(reopened.result);
    const database = new DatabaseSync(join(fixture.server.dataDir, 'happier-server-light.sqlite'));
    try {
      const press = async () => {
        const runId = randomUUID();
        const pressed = await pressUiWorkflowStart({
          definitionId, definition, runId, project: { machineId, directory: machine.workspaceDir },
          confirmed: true, refusal: 'inline',
        });
        expect(pressed.run).toBeNull();
        expect(database.prepare('SELECT id FROM AutomationRun WHERE id = ?').get(runId)).toBeUndefined();
        expect(pressed.refusal?.technicalDetails).toContainEqual(expect.objectContaining({ value: 'profile_launch_unavailable' }));
        expect(pressed.refusal?.message).not.toContain(profile.id);
        return pressed.refusal?.message;
      };
      expect(await press()).toContain(profile.name);
      expect(await ui.openSessionPresetCatalog(profile.id)).toBeNull();
      const refreshedRefusal = await press();
      expect(refreshedRefusal).toMatch(/\bPreset\b.*\bshar/i);
      expect(refreshedRefusal).not.toContain(profile.name);
    } finally { database.close(); }
  } finally { await ui.close(); }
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

it('runs a plain guest schedule on a Full computer after restart', async () => {
  const { guest, machine, act, step, askedFor, schedule, database, makeDue } = await guestSchedules('schedule-plain', 'plain');
  const prompt = `guest-plain-scheduled-${randomUUID()}`;
  try {
    const saved = await guest.withPersonActionClient(execute => schedule(execute, [step('plain-start', prompt)]));
    await machine.restart();
    await makeDue(saved.triggerId);
    await guest.withPersonActionClient(async execute => {
      let runId: string | undefined;
      await waitFor(async () => {
        const page = WorkflowRunListResultV1Schema.parse(await act(execute, 'workflow.run.list', { automationId: saved.automationId }));
        runId = page.runs[0]?.id;
        return runId !== undefined;
      }, { timeoutMs: 60_000, intervalMs: 1_000, failFast: true, context: 'the due start shows in the App' });
      expect(await act(execute, 'workflow.run.wait', { runId, timeoutSeconds: 180, conditions: ['terminal'] }))
        .toMatchObject({ observation: 'terminal', run: { id: runId, state: 'succeeded' } });
    });
    expect(await askedFor(prompt)).toHaveLength(1);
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
  expect(await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'full', principal: { kind: 'account', accountId: accountIdOf(guest) },
  })).toMatchObject({ kind: 'saved' });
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

it.each(modes)("shows a guest who can review on a Restricted computer (%s)", async mode => {
  const { owner, guest, stranger } = people[mode];
  const { ReviewEngineInventorySchema } = await import('@happier-dev/protocol/reviews/reviewEngines');
  const fake = await createIsolatedFakeClaudeControlShim({
    testDir: join(testDir, `restricted-guest-review-${mode}`), scenario: 'echo-user-text',
    captureEnvironmentKeys: [], logFullStdin: true, keepLaunchConfigDir: true,
  });
  const machine = await fixture.enrollDaemon(owner, { env: { ...FEATURES, HAPPIER_CLAUDE_PATH: fake.executablePath } });
  await initGitRepo({ repoDir: machine.workspaceDir });
  await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'restricted', principal: { kind: 'account', accountId: accountIdOf(guest) },
  });
  if (mode === 'encrypted') expect(await accept(owner, 'machines.access.prepareKeys', machine.target)).toEqual({ kind: 'prepared' });
  const { machineId } = machine.target;
  const placement = {
    executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir } },
  } as const;
  const list = { sessionId: null, machineId, includeDisabled: true, scope: 'repository' };
  const cli = await guest.actionsFromAccountCli();
  const listed = {
    app: await guest.withPersonActionClient(execute => execute('review.engines.list', list, placement)),
    cli: await cli.execute('review.engines.list', list, placement),
  };
  for (const [surface, result] of Object.entries(listed)) {
    expect.soft(result, `${surface}: ${JSON.stringify(result)}`).toMatchObject({ ok: true });
    if (result.ok) expect(ReviewEngineInventorySchema.parse(result.result).items).toContainEqual(expect.objectContaining({ engineId: 'claude', enabled: true }));
  }
  expect(await stranger.executeAsPerson('review.engines.list', list, placement)).toMatchObject({ ok: false });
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
  expect(await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'full', principal: { kind: 'account', accountId: accountIdOf(guest) },
  })).toMatchObject({ kind: 'saved' });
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
    const answersOnce = async (afterDue?: () => Promise<void>) => {
      starts += 1;
      await makeDue(triggerId);
      await afterDue?.();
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
    // The owner's Stop holds the scheduled input until they resume their Session.
    await byApp(async execute => { await act(execute, 'session.stop', { sessionId }); });
    await waitFor(async () => !(await isActive()), { timeoutMs: 90_000, intervalMs: 1_000, context: 'the Session stopped' });
    await answersOnce(async () => {
      await expect.poll(async () => {
        const session = await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, sessionId);
        return { active: session.active, failure: session.pendingActivationFailureDetails };
      }, { timeout: 90_000, interval: 1_000 }).toMatchObject({
        active: false, failure: { runtimeReason: 'held_by_person' },
      });
      expect(await askedFor(task)).toHaveLength(2);
      await byApp(async execute => { await act(execute, 'session.open', { sessionId, intent: 'resume' }); });
    });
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
