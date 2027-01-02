import { installationXWingFixture } from '../../../protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, it, onTestFinished } from 'vitest';
import { connectUiActionClient, installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { AcpBackendDefinitionV1Schema } from '@happier-dev/protocol/acp/catalog/settingsV1';
import { ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1, AccountSignInForOtherComputerOutputSchema } from '@happier-dev/protocol/auth/accountSignIns';
import { readOtherComputerSignIn } from '@happier-dev/protocol/auth/authToken';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { MachineAccessGrantsListResponseV1Schema, MachineAccessMutationResultV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { MachineInstallationIdentityV1Schema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { MachineProcessesAnswerV1Schema, type MachineProcessesAnswerV1 } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/actionSchemasV1';
import { McpServerCatalogEntryV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { PromptDocArtifactHeaderV1Schema, PromptDocBodyV1Schema } from '@happier-dev/protocol/prompts/library/promptDocV2';
import { SKILL_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/prompts/library/skills/skillActionSchemasV1';
import { openExternalActionRequesterAccountContextV1, openManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { RestrictedSessionStartValuesV1Schema } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { readSessionTitleInMetadata } from '@happier-dev/protocol/sessions/metadata/sessionTitle';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { buildSessionMessagesPath, SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { ProjectManifestV1Schema } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { resolveOrganizationPolicyFilePath } from '@happier-dev/cli-common/organizationPolicy/readOrganizationPolicyFile';
import { decodeJwtPayload, readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { readPrivateOwnerFile } from '../../../../apps/cli/src/daemon/privateBearerFile';
import { CustodySchema, requesterSessionCredentialPath } from '../../../../apps/cli/src/daemon/sessionEncryption/requesterSessionCustody';
import { selectOwnAgentKey, SYNTHETIC_CREDENTIAL_MARKER } from '../../src/testkit/ownAgentKey';
import { readEncryptedAccountWritePolicy, upsertEncryptedAccountSettingsV2, upsertPlainAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { asRecord } from '../../src/testkit/connectedServicesRecovery';
import { enrollAtAppSignIn } from '../../src/testkit/enrollAtAppSignIn';
import { FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeInvocation, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { readDaemonDiagnostics } from '../../src/testkit/daemon/daemon';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { extractAssistantCandidateTextsFromDecryptedRecord } from '../../src/testkit/providers/scenarios/sessionRuntime';
import { rotateTestAccountRecoveryKey } from '../../src/testkit/rotateTestAccountRecoveryKey';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchAllMessages, fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';

const START_MINT = bindExternalActionExecutionAuthorizationHttpPathV1('session.spawn_new');
const START_PATH = '/v1/actions/session.spawn_new';
const ACTION_PATH = /^\/v1\/actions\/([^/?]+)$/u;
const AUTOMATIONS = { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };

type EnrolledMachine = Readonly<{ target: Readonly<{ machineId: string }>; homeDir: string }>;

/** The sealed authorization a socket message carries, however deeply its frame nests it as JSON text. */
function findSealedAuthorization(value: unknown): unknown {
  if (typeof value === 'string') {
    try { return findSealedAuthorization(JSON.parse(value)); } catch { return undefined; }
  }
  if (!value || typeof value !== 'object') return undefined;
  if (!Array.isArray(value) && 'requesterAccountContext' in value && 'binding' in value) return value;
  for (const child of Object.values(value)) {
    const found = findSealedAuthorization(child);
    if (found) return found;
  }
  return undefined;
}

async function readPacketRecipient(machine: EnrolledMachine, serverIdentityId: string) {
  const { xWingSeed, ...identity } = JSON.parse(await readFile(join(machine.homeDir, 'installation-identity.json'), 'utf8')) as { xWingSeed?: string };
  const installation = MachineInstallationIdentityV1Schema.parse(identity);
  const installationXWing = xWingSeed ? {
    recipient: await createXWingDraft11Recipient(decodeBase64(xWingSeed, 'base64url')), kem: await loadXWingDraft11(),
  } : installationXWingFixture(decodeBase64(installation.privateKey, 'base64url'));
  return { machineId: machine.target.machineId, installationId: installation.installationId, serverIdentityId, installationXWing };
}

function readSealedAction(message: string) {
  return ExternalActionExecutionAuthorizationV1Schema.safeParse(findSealedAuthorization(message.replace(/^\d+/u, ''))).data;
}

type ForbiddenValue = Readonly<{ kind: string; text: string }>;

function assertNoAccountValues(text: string, values: readonly ForbiddenValue[], place: string) {
  for (const value of values) expect(text.includes(value.text), `${place}: ${value.kind}`).toBe(false);
}

/** Scan the fixture Machine only. Never follow symlinks or retain file contents. */
async function scanMachineHome(root: string, values: readonly ForbiddenValue[]): Promise<void> {
  const overlap = Math.max(...values.map(value => value.text.length)) - 1;
  for (const entry of await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw new Error('Cannot list the fixture Machine home');
  })) {
    assertNoAccountValues(entry.name, values, 'Machine home filename');
    const path = join(root, entry.name);
    if (entry.isDirectory()) await scanMachineHome(path, values);
    if (!entry.isFile()) continue;
    const stream = createReadStream(path, { encoding: 'latin1' });
    let tail = '';
    try {
      for await (const chunk of stream) {
        const text = tail + chunk;
        assertNoAccountValues(text, values, 'Machine home file');
        tail = text.slice(-overlap);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      if (error instanceof Error && error.message.startsWith('Machine home file: ')) throw error;
      throw new Error('Cannot scan a fixture Machine home file');
    }
  }
}

/** Add a boundary observation to this case's fake vendor only. The shim writes boolean findings and the channel.
 *  It checks JWTs in memory by Account subject, including all computer-bound sign-ins of that Account. */
async function observeVendorCustody(shim: Awaited<ReturnType<typeof createIsolatedFakeClaudeControlShim>>, memberAccountId: string) {
  const reportPath = `${shim.logPath}.custody`;
  const source = String.raw`
import { appendFileSync as appendCustodyObservation } from 'node:fs';
const memberAccountId = ${JSON.stringify(memberAccountId)};
function inspectVendorInput(place, text) {
  const custodyPath = /HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE|requester-session-credentials/iu.test(text);
  const accountSignIn = [...text.matchAll(/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/gu)].some(([candidate]) => {
    try {
      return JSON.parse(Buffer.from(candidate.split('.')[1], 'base64url').toString('utf8')).sub === memberAccountId;
    } catch { return false; }
  });
  appendCustodyObservation(${JSON.stringify(reportPath)}, JSON.stringify({ place, custodyPath, accountSignIn, runPrompt: text.includes('Report ready.') }) + '\n');
  if (accountSignIn || custodyPath) process.exit(1); // Stop before the fake vendor can log the supplied input.
}
inspectVendorInput('environment', Object.entries(process.env).flat().join('\n'));
inspectVendorInput('arguments', process.argv.join('\n'));
const originalStdinEmit = process.stdin.emit;
let stdinTail = '';
process.stdin.emit = function(event, ...args) {
  if (event === 'data') {
    stdinTail += args[0].toString();
    const lines = stdinTail.split('\n');
    stdinTail = lines.pop() ?? '';
    for (const line of lines) inspectVendorInput('stdin', line);
  }
  if (event === 'end' && stdinTail) inspectVendorInput('stdin', stdinTail);
  return originalStdinEmit.call(this, event, ...args);
};
`;
  await writeFile(shim.executablePath, source + await readFile(shim.executablePath, 'utf8'));
  return async (action: string) => {
    const report = await readFile(reportPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return '';
      throw new Error('Cannot read the fake Agent custody observations');
    });
    const observations = report.trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as {
      place: 'environment' | 'arguments' | 'stdin'; custodyPath: boolean; accountSignIn: boolean; runPrompt: boolean;
    });
    for (const { place, custodyPath, accountSignIn } of observations) {
      expect(accountSignIn, `${action} Claude ${place}: member Account sign-in`).toBe(false);
      expect(custodyPath, `${action} Claude ${place}: requester custody path`).toBe(false);
    }
    return observations;
  };
}

/** A Team member and the Machine another member shares with them, on one real Home. */
async function shareMachineWithMember(onStartMint: () => void = () => {}, options: Readonly<{
  plain?: boolean;
  captureStartupInstructions?: boolean;
  permissionPrompt?: boolean;
  selectAgentKey?: boolean;
  openCode?: boolean;
  lockedQuietReportMinutes?: number;
  observeSignInCustody?: boolean;
}> = {}) {
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`restricted-app-start-${randomUUID()}`);
  const workspace = await createTempDirHandle({ prefix: 'restricted-app-start-' });
  onTestFinished(() => workspace.cleanup());
  const fixture = await startTeamSetupFFixture({ testDir, dbProvider: options.observeSignInCustody ? 'postgres' : 'sqlite',
    serverEnv: { ...AUTOMATIONS, ...(options.plain ? { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } : {}) },
    observeActionRequests: true, advertiseRequestObservationEndpoint: true, captureUpgradedMessages: true, captureRequestBody: request => request.method === 'POST' && ACTION_PATH.test(request.path),
    captureResponseBody: request => request.path === START_MINT
      || options.observeSignInCustody === true && request.path === ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1,
    beforeHttpRequest: request => { if (request.path === START_MINT) onStartMint(); } });
  onTestFinished(() => fixture.stop());
  const permissionPath = join(workspace.path, 'approved.txt');
  const vendor = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: !options.observeSignInCustody,
    captureStartupInstructions: options.captureStartupInstructions,
    ...(options.permissionPrompt ? { scenario: 'permission-redirect-write', permissionWritePath: permissionPath } : {}) });

  type Person = Awaited<ReturnType<typeof fixture.createAccount>>;
  const accountIdOf = (person: Person) => {
    const accountId = readAccountIdFromToken(person.credentials.token);
    if (!accountId) throw new Error('Fixture credential omitted its Account');
    return accountId;
  };
  const accept = async (pending: ReturnType<Person['executeAsPerson']>, label: string) => {
    const settled = await pending;
    if (!settled.ok) throw new Error(`${label} refused: ${options.observeSignInCustody ? settled.errorCode : JSON.stringify(settled)}`);
    return settled.result;
  };

  const plainAccount = options.plain ? { encryptionMode: 'plain' as const } : undefined;
  const owner = await fixture.createAccount('owner', plainAccount);
  const member = await fixture.createAccount('member', plainAccount ?? { encryption: 'predecessor' });
  if (!options.plain) await enrollAtAppSignIn(fixture.server.baseUrl, member);
  onTestFinished(installPersonFirstUseAnswerBoundary());
  await fixture.claimHomeOwner(owner);
  const team = TeamCreationResultV1Schema.parse(await accept(owner.executeAsPerson('teams.create', { v: 1, name: 'Restricted start',
    initialOwnerAccountId: accountIdOf(owner), requestKey: randomUUID() }), 'Team creation'));
  await accept(owner.executeAsPerson('teams.members.add', { v: 1, teamId: team.id, accountId: accountIdOf(member),
    role: 'member', historyAccess: 'all_existing' }), 'Team join');
  if (options.openCode) await writeOpenCodeResponsesBoundary(testDir, { echo: true });
  const policyEnv = await (async () => {
    if (options.lockedQuietReportMinutes === undefined) return {};
    const preload = join(testDir, 'read-company-policy.mjs');
    const policy = join(testDir, 'company-policy.json');
    await writeFile(policy, JSON.stringify({ schemaVersion: 3, organization: 'Example Company',
      sessionDefaults: { locked: true,
        values: { settings: { coordinationHelperQuietReport: { afterMinutes: options.lockedQuietReportMinutes } } } } }));
    // Redirect the installed policy's file path; the daemon runs its real policy loader.
    await writeFile(preload, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const read = fs.readFileSync;
fs.readFileSync = function(path, ...args) {
  return read.call(this, path === ${JSON.stringify(resolveOrganizationPolicyFilePath('linux'))} ? ${JSON.stringify(policy)} : path, ...args);
};
syncBuiltinESMExports();
`);
    return { NODE_OPTIONS: [fixture.sourceOptions, '--import', pathToFileURL(preload).href].join(' ') };
  })();
  const machine = await fixture.enrollDaemon(owner, { workspaceDir: workspace.path,
    env: { ...AUTOMATIONS, ...policyEnv, HAPPIER_CLAUDE_PATH: vendor.executablePath,
      ...(options.openCode ? { HAPPIER_OPENCODE_BACKEND_MODE: 'server',
        HAPPIER_OPENCODE_PATH: join(testDir, process.platform === 'win32' ? 'opencode.cmd' : 'opencode') } : {}) } });

  const grantMachine = async (accessClass: 'full' | 'restricted') => {
    // A refused share comes back as a successful Action result.
    expect(MachineAccessMutationResultV1Schema.parse(await accept(owner.executeAsPerson('machines.access.grant.set', { ...machine.target,
      principal: { kind: 'account', accountId: accountIdOf(member) }, level: 'view', accessClass }), 'Share'))).toMatchObject({ kind: 'saved' });
    if (!options.plain) await accept(owner.executeAsPerson('machines.access.prepareKeys', machine.target), 'Machine key delivery');
  };
  const grantFull = () => grantMachine('full');
  const shareFull = async () => {
    await grantFull();
    expect(MachineAccessGrantsListResponseV1Schema.parse(
      await accept(member.executeAsPerson('machines.access.grants.list', { ...machine.target, includeAccessClass: true }), 'Shared access')).access)
      .toMatchObject({ accessState: 'ready', resourceMode: options.plain ? 'plain' : 'e2ee', effectiveAccessClass: 'full' });
  };
  // That Machine never lends its own sign-in, so the member selects a key of theirs.
  let ownKey: ReturnType<typeof selectOwnAgentKey> | undefined;
  const startInput = async () => {
    const selectedKey = !options.openCode && (!options.plain || options.selectAgentKey)
      ? await (ownKey ??= selectOwnAgentKey(member, `${SYNTHETIC_CREDENTIAL_MARKER}member`))
      : undefined;
    const permissionMode = options.permissionPrompt ? 'default' : 'read-only';
    const updatedAtMs = Date.now();
    return {
      ...selectedKey,
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
      agentTarget: { kind: 'agent', identity: options.openCode ? BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.opencode : BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.claude },
      permissionMode, approvalProfileId: null,
      configuration: { mode: { value: null, updatedAtMs }, model: { value: null, updatedAtMs, selectionSource: 'explicit' },
        permissionIntent: { value: permissionMode, updatedAtMs }, options: {} },
      connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
    };
  };
  const start = async (transport: 'app' | 'cli' = 'app', choices: Readonly<Record<string, unknown>> = {}) => {
    // The person's app, or a CLI signed in with their own Account.
    const execute = transport === 'cli' ? (await member.actionsFromAccountCli()).execute : member.executeAsPerson;
    const started = await execute('session.spawn_new', { ...await startInput(), ...choices });
    return joinSessionStart(member, machine.target.serverId, started);
  };

  /** Whether an Action request or socket message hands over the person's sign-in. A start's sealed packet travels in the same
   *  field; the signed start names it, and the last journey opens one to show that it holds no sign-in. A person's read of
   *  their start's operation seals a one-use transport key in that field too; the first journey opens each of those. */
  const carriesSignIn = (text: string) => /requesterAccountContext\\*":\s*\{/u.test(text) && !/restrictedSessionSpawnCodec\\*":\s*true/u.test(text);
  let operationReads = 0;
  /** The Actions sent through the Home since the last call, by the person's app and by their own Machine. */
  const takeSentActions = () => {
    const sent = fixture.requestProxy!.entries().flatMap(request => {
      const actionId = request.method === 'POST' ? ACTION_PATH.exec(request.path)?.[1] : undefined;
      if (!actionId) return [];
      if (!request.body?.complete) throw new Error(`The ${actionId} request was not captured`);
      return [{ actionId, carriesSignIn: carriesSignIn(request.body.text) }];
    });
    fixture.takeRequestObservations();
    operationReads += sent.filter(action => action.actionId === 'action.operations.get').length;
    return sent;
  };
  /** Every socket message the Home delivered to a Machine or an app so far. */
  const socketMessages = () => fixture.requestProxy!.upgradedMessages();
  return { fixture, owner, member, machine, accept, grantMachine, grantFull, shareFull, start, takeSentActions, socketMessages, carriesSignIn, accountIdOf, workspace, testDir,
    vendor, permissionPath, operationReads: () => operationReads };
}

it.runIf(process.platform === 'linux').each([false, true])(
  'returns a scoped detached Run quiet setting through CLI with Company lock %s',
  async locked => {
    const { accept, accountIdOf, fixture, grantMachine, machine, member, owner } = await shareMachineWithMember(undefined,
      { plain: true, selectAgentKey: true, ...(locked ? { lockedQuietReportMinutes: 15 } : {}) });
    const baseUrl = fixture.server.baseUrl;
    await upsertPlainAccountSettingsV2({ baseUrl, token: owner.auth.token,
      settings: { coordinationHelperQuietReport: { afterMinutes: 25 } } });
    await upsertPlainAccountSettingsV2({ baseUrl, token: member.auth.token,
      settings: { coordinationHelperQuietReport: { afterMinutes: 5 } } });
    expect(accountIdOf(member)).not.toBe(accountIdOf(owner));
    await grantMachine('restricted');
    const selectedKey = await selectOwnAgentKey(member, `${SYNTHETIC_CREDENTIAL_MARKER}run-requester`);
    const scope = { executionRunTargetMachineId: machine.target.machineId,
      externalActionTarget: { kind: 'machine', machineId: machine.target.machineId,
        project: { machineId: machine.target.machineId, directory: machine.workspaceDir } } } satisfies Parameters<typeof member.executeAsPerson>[2];
    const sourceId = randomUUID();
    const sourceRef = { serverId: machine.target.serverId, sourceId };
    const expected = locked
      ? { status: 'available', source: 'policy', value: { afterMinutes: 15 }, lock: { organization: 'Example Company' } }
      : { status: 'unavailable', source: 'team', failure: { ok: false, errorCode: 'source_unavailable' } };
    const cli = await member.actionsFromAccountCli();
    const result = await cli.execute('execution.run.start', { ...selectedKey, sessionId: null, intent: 'agent',
      backendTarget: { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.claude },
      instructions: 'Reply ready.', permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived',
      ioMode: 'request_response', cwd: machine.workspaceDir, projectContext: { sourceRef }, localInputId: randomUUID(),
    }, scope);
    if (!result.ok) throw new Error(`Scoped detached Run refused (${result.errorCode})`);
    const started = ExecutionRunStartResponseSchema.parse(result.result);
    await accept(cli.execute('execution.run.stop', { sessionId: null, runId: started.runId }, scope), 'Stop Run');
    expect(started).toMatchObject({ quietReport: expected });
    if (!locked) expect(started).not.toHaveProperty('quietReport.value');
  });

it('lists only the encrypted requester’s current Session through its native Agent bridge', async () => {
  const { accept, fixture, grantMachine, machine, member, start, vendor } = await shareMachineWithMember();
  await grantMachine('restricted');
  const startSession = async (title: string) => {
    const result = SessionSpawnNewActionResultV1Schema.parse(await accept(start(), 'Restricted Session start'));
    if (result.type !== 'success') throw new Error(`Restricted Session start returned ${result.type}`);
    await accept(member.executeAsPerson('session.title.set', {
      serverId: machine.target.serverId, sessionId: result.sessionId, title,
    }), 'Set Session title');
    return result.sessionId;
  };
  const siblingId = await startSession('Other requester Session');
  const title = 'Current requester Session';
  const sessionId = await startSession(title);
  expect(sessionId).not.toBe(siblingId);

  const listed = await fixture.executeSessionMcpAction(member, { sessionId, logPath: vendor.logPath },
    'session.list', {}, { sendPrompt: member.executeAsPerson, waitForTerminal: false });
  if (!listed.ok) throw new Error(`Native Session list refused: ${JSON.stringify({ errorCode: listed.errorCode, details: listed.details })}`);
  expect(listed).toMatchObject({
    ok: true,
    result: { sessions: [expect.objectContaining({ id: sessionId, title, agentId: 'claude' })], hasNext: false },
  });
});

it.each([
  { mode: 'encrypted', transport: 'app' },
  { mode: 'plain', transport: 'app' },
  { mode: 'plain', transport: 'cli' },
] as const)('brings a $mode scoped Session’s selected values from the $transport to the daemon', async ({ mode, transport }) => {
  const { accept, fixture, grantMachine, machine, member, owner, start } =
    await shareMachineWithMember(undefined, { plain: mode === 'plain', selectAgentKey: true });
  const scmGitIdentity = { name: 'Guest Commit Author', email: 'guest-author@example.test' };
  const baseUrl = fixture.server.baseUrl;
  if (mode === 'plain') {
    await upsertPlainAccountSettingsV2({ baseUrl, token: owner.auth.token,
      settings: { scmGitIdentity: { name: 'Machine Owner', email: 'owner-author@example.test' } } });
    await upsertPlainAccountSettingsV2({ baseUrl, token: member.auth.token, settings: { scmGitIdentity } });
  } else {
    const token = member.auth.token;
    await upsertEncryptedAccountSettingsV2({ baseUrl, token, settings: { scmGitIdentity },
      material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(member.auth.accountSigningSeed) },
      writePolicy: await readEncryptedAccountWritePolicy({ baseUrl, token }) });
  }
  const choose = (actionId: ActionId, input: unknown) => accept(member.executeAsPerson(actionId, input), actionId);
  const skillName = 'scoped-guest-skill';
  const { skillId } = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.create'].parse(await choose('skills.create', {
    name: skillName, files: [{ path: 'SKILL.md', contentKind: 'utf8',
      contentBase64: Buffer.from(`---\nname: ${skillName}\ndescription: A member-owned skill\n---\nMember skill instructions.\n`).toString('base64') }],
  }));
  const artifactId = randomUUID();
  const markdown = 'Review the guest’s code before merging.';
  await choose('artifact.create', { artifactId,
    header: PromptDocArtifactHeaderV1Schema.parse({ v: 1, kind: 'prompt_doc.v2', title: 'Guest instructions' }),
    body: JSON.stringify(PromptDocBodyV1Schema.parse({ v: 1, markdown, createdAtMs: 1, updatedAtMs: 1 })),
  });
  const catalog = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.list'].parse(await choose('mcp.servers.list', {}));
  if (catalog.status !== 'ready') throw new Error(`The guest’s tool servers are ${catalog.status}`);
  const tool = { id: randomUUID(), name: 'guest_tools' };
  expect(await choose('mcp.servers.create', { expectedRevision: catalog.revision,
    where: { kind: 'replace', rules: [{ target: { t: 'allMachines' }, enabled: true }] },
    entry: McpServerCatalogEntryV1Schema.parse({ ...tool, title: tool.name, transport: 'stdio',
      stdio: { command: 'guest-tool-server', args: [] }, env: {}, tools: { overrides: {} },
      createdAt: Date.now(), updatedAt: Date.now() }),
  })).toMatchObject({ status: 'updated' });
  await grantMachine('restricted');
  const started = SessionSpawnNewActionResultV1Schema.parse(await accept(start(transport, {
    capabilitySelection: { skills: { v: 1, forceIncludeSkillIds: [skillId], forceExcludeSkillIds: [], excludeNativeSkillNames: [] } },
    promptStack: [{ id: 'guest-prompt', ref: { kind: 'doc', artifactId }, enabled: true, placement: 'system_append' }],
  }), 'Scoped Session start'));
  if (started.type !== 'success') throw new Error(`Restricted Session start failed: ${started.type}`);

  const directory = join(machine.homeDir, 'tmp');
  let received: unknown;
  await waitFor(async () => {
    for (const name of await readdir(directory, { recursive: true })) {
      if (!/daemon-sessions[^/\\]*[/\\][^/\\]+\.json$/u.test(name)) continue;
      const marker = JSON.parse(await readFile(join(directory, name), 'utf8')) as {
        happySessionId?: string;
        scopedSessionRequester?: { startValues?: unknown };
      };
      if (marker.happySessionId !== started.sessionId || !marker.scopedSessionRequester) continue;
      received = marker.scopedSessionRequester.startValues;
      return true;
    }
    return false;
  }, { context: 'the receiving daemon’s scoped Session marker' });
  expect(RestrictedSessionStartValuesV1Schema.parse(received)).toMatchObject({
    gitIdentity: scmGitIdentity,
    skills: expect.arrayContaining([expect.objectContaining({ skillId, name: skillName, digest: expect.any(String) })]),
    prompts: { sessionBlocks: expect.arrayContaining([expect.stringContaining(markdown)]) },
    mcp: { servers: [tool] },
  });
});

it.each([false, true])('uses guest guidance %s on a Restricted App start and reopen', async enabled => {
  const { accept, fixture, grantMachine, machine, member, owner, socketMessages, start, vendor, workspace } =
    await shareMachineWithMember(undefined, { captureStartupInstructions: true });
  const { baseUrl } = fixture.server;
  for (const [person, selected] of [[member, enabled], [owner, !enabled]] as const) {
    const { token, accountSigningSeed: secret } = person.auth;
    await upsertEncryptedAccountSettingsV2({ baseUrl, token, secret,
      writePolicy: await readEncryptedAccountWritePolicy({ baseUrl, token }),
      settings: { codingPromptBehaviorV1: { v: 1, visualSuggestions: selected, responseOptions: selected ? 'agent' : 'disabled' } },
    });
  }
  const script = 'portable-root-check';
  const subfolder = join(workspace.path, 'subfolder');
  await mkdir(subfolder);
  await mkdir(join(workspace.path, '.happier'));
  await writeFile(join(workspace.path, '.happier', 'project.json'), JSON.stringify(ProjectManifestV1Schema.parse({
    version: 1,
    scripts: { [script]: { execution: 'portable', source: { kind: 'command', command: 'printf checked' } } },
  })));
  expect(await accept(owner.executeAsPerson('projects.open', {
    ...machine.target, source: { kind: 'folder', path: workspace.path }, materialization: { kind: 'attach' },
  }), 'Open the owner’s Project')).toMatchObject({ kind: 'opened' });

  await grantMachine('restricted');
  const started = SessionSpawnNewActionResultV1Schema.parse(await accept(
    start('app', { directory: { kind: 'path', path: subfolder } }), 'Restricted App start'));
  if (started.type !== 'success') throw new Error(`Session did not start (${started.type})`);
  expect(socketMessages().some(message => {
    const authorization = ExternalActionExecutionAuthorizationV1Schema.safeParse(findSealedAuthorization(message.replace(/^\d+/u, '')));
    return authorization.success && authorization.data.binding.actionId === 'session.spawn_new'
      && authorization.data.binding.restrictedSessionSpawnCodec === true && authorization.data.binding.sealsRequesterSignIn !== true;
  })).toBe(true);

  const { sessionId } = started;
  await accept(member.executeAsPerson('session.message.send', { sessionId, message: 'Inspect the selected folder' }), 'Guest turn');
  await fixture.assertSessionAgentOutput(member, sessionId);
  const readPrompts = async (pid: unknown) => (await readFakeClaudeLogEvents(vendor.logPath))
    .filter(event => event.type === 'startup_instructions' && event.pid === pid).map(event => String(event.text));
  const assertGuestInstructions = (prompts: readonly string[]) => {
    expect(prompts.length).toBeGreaterThan(0);
    for (const prompt of prompts) {
      expect(prompt).not.toContain(script);
      expect(prompt.includes('Show a chart for a trend')).toBe(enabled);
      expect(prompt.includes('<options>')).toBe(enabled);
    }
  };
  const original = await waitForFakeClaudeInvocation(vendor.logPath, invocation => invocation.mode === 'sdk');
  await waitForFakeClaudeUserText(vendor.logPath, text => text.includes('Inspect the selected folder'), { invocationId: original.invocationId });
  assertGuestInstructions(await readPrompts(original.pid));
  await accept(member.executeAsPerson('session.stop', { sessionId }), 'Guest Stop');
  await waitFor(async () => !(await fetchSessionV2(baseUrl, member.auth.token, sessionId)).active,
    { context: 'Guest Session stopped at Home' });
  await member.withPersonActionClient(async (execute, compose) => {
    await accept(execute('settings.set', { anchor: 'session.composer.inactiveResume', value: 'when_available' }), 'Resume after sending');
    expect(await compose(sessionId, 'Continue inspecting the selected folder')).toMatchObject({ type: 'success' });
    const reopened = await waitForFakeClaudeInvocation(vendor.logPath,
      invocation => invocation.mode === 'sdk' && invocation.pid !== original.pid && invocation.argv.includes('--resume'));
    await waitForFakeClaudeUserText(vendor.logPath, text => text.includes('Continue inspecting'), { invocationId: reopened.invocationId });
    assertGuestInstructions(await readPrompts(reopened.pid));
  });
});


it.each(['plain', 'encrypted'] as const)('approves and resumes a Full-share Session as its guest (%s)', async (mode) => {
  const { accept, fixture, machine, member, owner, permissionPath, shareFull, start, vendor } =
    await shareMachineWithMember(undefined, { plain: mode === 'plain', permissionPrompt: true });
  await shareFull();
  const started = SessionSpawnNewActionResultV1Schema.parse(await accept(start(), 'Full-share Start'));
  if (started.type !== 'success') throw new Error(`Full-share Start returned ${started.type}`);
  const { sessionId } = started;
  const { baseUrl } = fixture.server;
  printSessionOnFailure({ machine, sessionId, readSession: () => fetchSessionV2(baseUrl, member.auth.token, sessionId) });
  const assertAssistantText = async (requiredText: string) => {
    if (mode === 'encrypted') return fixture.assertSessionAgentOutput(member, sessionId, requiredText);
    const path = buildSessionMessagesPath({ sessionId, scope: 'main', afterSeq: 0 });
    await waitFor(async () => {
      const response = await fetchJson<unknown>(baseUrl + path, { headers: { Authorization: `Bearer ${member.auth.token}` } });
      expect(response.status).toBe(200);
      return SessionMessagesPageV1Schema.parse(response.data).messages.some(({ content }) => {
        const record = content.t === 'plain' ? asRecord(content.v) : null;
        return record !== null && extractAssistantCandidateTextsFromDecryptedRecord(record).some(text => text.includes(requiredText));
      });
    }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: `guest reads Agent reply containing ${requiredText}` });
  };
  const send = async (execute: typeof member.executeAsPerson, message: string) => {
    const result = await accept(execute('session.message.send', { sessionId, message, reply: 'none' }), message);
    expect(SessionMessageSendResultV1Schema.parse(result)).toMatchObject({ status: 'accepted' });
  };

  const { original, nativeConversationId } = await member.withPersonActionClient(async execute => {
    await send(execute, 'First message: write the agreed file');

    const ask = await waitForWriteAsk(member, sessionId);
    expect(existsSync(permissionPath)).toBe(false);
    // The installation's owner cannot read the guest's pending Ask or Session.
    // Use their own Home request without replacing the mounted guest App.
    const ownerRead = await fetchJson<unknown>(`${baseUrl}/v2/sessions/${sessionId}`,
      { headers: { Authorization: `Bearer ${owner.auth.token}` } });
    expect(ownerRead.status).toBe(404);
    const answer = { sessionId, ...ask, decision: 'allow' };
    expect(await accept(execute('session.permission.respond', answer), 'Guest Allow')).toMatchObject({ ok: true });
    await waitFor(async () => existsSync(permissionPath)
      && await readFile(permissionPath, 'utf8') === 'hello from ui e2e 1',
      { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'the Agent finishes the approved Write' });
    await assertAssistantText('Attempting to write');

    await send(execute, 'Second message: reply after the Write');
    await assertAssistantText('FAKE_CLAUDE_OK_2');

    const original = await waitForFakeClaudeInvocation(vendor.logPath, invocation => invocation.mode === 'sdk');
    const transcripts = (await readdir(join(vendor.configDir, 'projects'), { recursive: true }))
      .filter(path => path.endsWith('.jsonl'));
    expect(transcripts).toHaveLength(1);
    const nativeConversationId = transcripts[0].split(/[\\/]/u).at(-1)?.slice(0, -'.jsonl'.length);
    expect(nativeConversationId).toBeTruthy();

    await accept(execute('session.stop', { sessionId }), 'Guest Stop');
    await waitFor(async () => !(await fetchSessionV2(baseUrl, member.auth.token, sessionId)).active,
      { context: 'Guest Session stops at Home' });
    return { original, nativeConversationId };
  });

  // Open the conversation from a new App connection, after the first one closed.
  await member.withPersonActionClient(async (execute, composeMessage) => {
    const seen = new Set([original.invocationId]);
    const expectSameConversation = async (message: string) => {
      const resumed = await waitForFakeClaudeInvocation(vendor.logPath,
        invocation => invocation.mode === 'sdk' && !seen.has(invocation.invocationId));
      seen.add(resumed.invocationId);
      expect(resumed.argv).toContain('--resume');
      expect(resumed.argv[resumed.argv.indexOf('--resume') + 1]).toBe(nativeConversationId);
      await waitForFakeClaudeUserText(vendor.logPath, text => text.includes(message), { invocationId: resumed.invocationId });
    };
    // The stand-in Agent asks to write in the first turn of each process, so every reopened one shows that
    // its Ask reaches the guest, their Allow reaches it, and the Home hears how it ended.
    const expectAnswerableWork = async () => {
      await rm(permissionPath, { force: true });
      const { requestId, turnId } = await waitForWriteAsk(member, sessionId);
      await accept(execute('session.permission.respond', { sessionId, requestId, turnId, decision: 'allow' }), 'Allow after reopening');
      await waitFor(() => existsSync(permissionPath), { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'approved Write reaches the reopened Agent' });
      await waitForSettledAsk(member, sessionId, requestId);
    };
    // That Machine holds no sign-in of an encrypted guest, so their waiting message itself reopens the Session.
    if (mode === 'plain') await accept(execute('session.open', { sessionId, intent: 'resume' }), 'Guest Resume');
    // Sends as the message field does; the person's own setting decides whether a Session that ended starts again.
    const compose = async (message: string, file?: Parameters<typeof composeMessage>[2]) => {
      const sent = await composeMessage(sessionId, message, file);
      expect(sent, JSON.stringify(sent)).toMatchObject({ type: 'success' });
    };
    const resumeAfterSending = async (value: 'when_available' | 'manual') =>
      void await accept(execute('settings.set', { anchor: 'session.composer.inactiveResume', value }), `Resume after sending: ${value}`);
    const readSession = () => fetchSessionV2(baseUrl, member.auth.token, sessionId);
    const ended = (context: string) => waitFor(async () => !(await readSession()).active,
      { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context });
    // A reopened Agent starts its process with the next input.
    const message = 'Third message: continue after reopening';
    await compose(message);
    await expectSameConversation(message);
    if (mode === 'plain') return;
    await expectAnswerableWork();

    process.kill(await readRunnerPid(machine.homeDir, sessionId), 'SIGKILL');
    await ended('crashed guest Session ends at Home');
    const afterCrash = 'Fourth message: continue after the runner crashed';
    await send(execute, afterCrash);
    await expectSameConversation(afterCrash);
    await expectAnswerableWork();

    await resumeAfterSending('when_available');
    const whileOff = 'Fifth message: sent while that computer was off';
    const runnerPid = await readRunnerPid(machine.homeDir, sessionId);
    await machine.restart(async () => {
      if (isRunning(runnerPid)) process.kill(runnerPid, 'SIGKILL');
      // Nobody is left on that computer to report the end, so the Home concludes it from the silence.
      await waitFor(async () => !(await readSession()).active, { timeoutMs: SERVER_CONFIG.HAPPIER_PRESENCE_SESSION_TIMEOUT_MS.default
        + FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'guest Session ends at Home while its computer is off' });
      await compose(whileOff);
    });
    await expectSameConversation(whileOff);
    await expectAnswerableWork();

    await resumeAfterSending('manual');
    await accept(execute('session.stop', { sessionId }), 'Guest Stop before a message that waits');
    await ended('Guest Session stops again at Home');
    const waiting = 'Sixth message: wait until I resume';
    await compose(waiting);
    const { data } = await listPendingQueueV2({ baseUrl, token: member.auth.token, sessionId });
    expect(data.pending).toEqual([expect.objectContaining({ requestedAction: { v: 1, kind: 'enqueue' }, status: 'queued' })]);
    expect((await readSession()).pendingActivationAuthorization ?? null).toBeNull();

    const stopAgain = async () => {
      await accept(execute('session.stop', { sessionId }), 'Guest Stop before Resume');
      await ended('Guest Session stops before Resume');
    };
    const resume = async () => accept(execute('session.open', { sessionId, intent: 'resume' }), 'Guest Resume without a message');
    const expectRunningWithNothingWaiting = async () => waitFor(async () => {
      const { active, pendingCount } = await readSession();
      return active && pendingCount === 0;
    }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'Resume starts the guest Session and ends' });
    // Resume starts the Session and delivers what they left waiting.
    await resume();
    await expectSameConversation(waiting);
    await expectAnswerableWork();
    await expectRunningWithNothingWaiting();

    // Without a message it starts the Session too, and leaves nothing waiting.
    await stopAgain();
    await resume();
    await expectRunningWithNothingWaiting();
    const afterResume = 'Seventh message: sent after Resume';
    await send(execute, afterResume);
    await expectSameConversation(afterResume);
    await expectAnswerableWork();

    // Two presses and a message at once start it once, and only the message reaches the Agent.
    await stopAgain();
    await Promise.all([resume(), resume()]);
    const withResume = 'Eighth message: sent together with two presses on Resume';
    await send(execute, withResume);
    await expectSameConversation(withResume);
    await expectAnswerableWork();
    await expectRunningWithNothingWaiting();

    // A file for a stopped Session: Resume is done once it runs, so the file finds it there and the message names it.
    await stopAgain();
    await resume();
    const withFile = 'Ninth message: read the file I attached';
    const file = { name: 'guest-notes.txt', bytes: new TextEncoder().encode('written by the guest') };
    await compose(withFile, file);
    await expectSameConversation(withFile);
    await waitForFakeClaudeUserText(vendor.logPath, text => text.includes(withFile) && text.includes('guest-notes.txt'));
    const folder = join(permissionPath, '..');
    const taken = (await readdir(folder, { recursive: true })).filter(path => path.endsWith('guest-notes.txt'));
    expect(taken).toHaveLength(1);
    expect(await readFile(join(folder, taken[0]), 'utf8')).toBe('written by the guest');
    await expectAnswerableWork();
    const agentLog = await readFakeClaudeLogEvents(vendor.logPath);
    expect(new Set(agentLog.filter(({ type, mode: kind }) => type === 'invocation' && kind === 'sdk').map(({ invocationId }) => invocationId))).toEqual(seen);
    expect(JSON.stringify(agentLog)).not.toContain('open_request');
  });
});

it.each(['plain', 'encrypted'] as const)('lets a guest\'s running work finish after the owner removed their access (%s)', async (mode) => {
  const { accept, accountIdOf, fixture, machine, member, owner, permissionPath, shareFull, start } =
    await shareMachineWithMember(undefined, { plain: mode === 'plain', permissionPrompt: true });
  await shareFull();
  const started = SessionSpawnNewActionResultV1Schema.parse(await accept(start(), 'Full-share Start'));
  if (started.type !== 'success') throw new Error(`Full-share Start returned ${started.type}`);
  const { sessionId } = started;
  const readSession = () => fetchSessionV2(fixture.server.baseUrl, member.auth.token, sessionId);
  printSessionOnFailure({ machine, readSession, sessionId });
  // One process holds one signed-in App, so the two people use theirs one after the other.
  await accept(member.executeAsPerson('session.message.send', { sessionId, message: 'Write the agreed file', reply: 'none' }), 'Message while shared');
  const ask = await waitForWriteAsk(member, sessionId);
  expect(existsSync(permissionPath)).toBe(false);
  await accept(owner.executeAsPerson('machines.access.grant.remove', { ...machine.target,
    principal: { kind: 'account', accountId: accountIdOf(member) } }), 'Access removal');

  await member.withPersonActionClient(async execute => {
    expect(await accept(execute('session.permission.respond', { sessionId, ...ask, decision: 'allow' }), 'Allow after removal'))
      .toMatchObject({ ok: true });
    await waitFor(() => existsSync(permissionPath), { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'approved Write reaches the Agent' });
    // The runner settles the answered Ask and ends its turn at the Home.
    await waitForSettledAsk(member, sessionId, ask.requestId);
    await waitFor(async () => (await readSession()).latestTurnStatus === 'completed',
      { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'the running turn ends at the Home' });

    const late = await execute('session.message.send', { sessionId, message: 'New work after removal', reply: 'none' });
    expect(late, JSON.stringify(late)).toMatchObject({ ok: false });
  });
  // Without access the Session waits for nothing more, so it ends with its turn.
  await waitFor(async () => !(await readSession()).active,
    { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'the guest Session ends by itself after its turn' });
});

it('lets the guest and the owner of the computer stop work that still runs after the access was removed', async () => {
  const { accept, accountIdOf, fixture, machine, member, owner, permissionPath, shareFull, start } =
    await shareMachineWithMember(undefined, { permissionPrompt: true });
  await shareFull();
  const startWaitingWork = async () => {
    const started = SessionSpawnNewActionResultV1Schema.parse(await accept(start(), 'Full-share Start'));
    if (started.type !== 'success') throw new Error(`Full-share Start returned ${started.type}`);
    const { sessionId } = started;
    const readSession = () => fetchSessionV2(fixture.server.baseUrl, member.auth.token, sessionId);
    printSessionOnFailure({ machine, readSession, sessionId });
    await accept(member.executeAsPerson('session.message.send', { sessionId, message: 'Write the agreed file', reply: 'none' }), 'Message while shared');
    await waitForWriteAsk(member, sessionId);
    return { sessionId, ended: (context: string) => waitFor(async () => !(await readSession()).active,
      { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context }) };
  };
  const stoppedByGuest = await startWaitingWork();
  const stoppedByOwner = await startWaitingWork();
  await accept(owner.executeAsPerson('machines.access.grant.remove', { ...machine.target,
    principal: { kind: 'account', accountId: accountIdOf(member) } }), 'Access removal');

  await accept(member.executeAsPerson('session.stop', { sessionId: stoppedByGuest.sessionId }), 'Guest Stop after removal');
  await stoppedByGuest.ended('the guest stops their Session after the removal');

  // One sign-in for the whole wait: a new one for every look runs into the Home's sign-in limit.
  await owner.withPersonActionClient(async execute => {
    const seen: { answer?: MachineProcessesAnswerV1 } = {};
    const readWork = () => seen.answer?.owners.find(({ owner: of }) => of.kind === 'session' && of.sessionId === stoppedByOwner.sessionId);
    // That computer first counts its processes after it was asked.
    await waitFor(async () => {
      seen.answer = MachineProcessesAnswerV1Schema.parse(await accept(
        execute('machines.processes.list', { ...machine.target, scope: 'happier', view: 'tree' }), 'Processes of that computer'));
      return Boolean(readWork()?.root);
    }, { context: 'the owner of the computer sees the guest Session\'s process' });
    const work = readWork();
    if (!work?.root) throw new Error('The guest Session has no process on its computer');
    expect(await accept(execute('machines.processes.stop', { ...machine.target,
      targets: [{ ref: work.root.ref, expect: { level: work.root.level, owner: work.owner } }] }), 'Stop by the owner of the computer'))
      .toMatchObject({ status: 'ended' });
  });
  await stoppedByOwner.ended('the owner of the computer stops the guest Session');
  expect(existsSync(permissionPath)).toBe(false);
});

/** Prints what the Home and that computer's daemon knew about a Session when its case fails, before the fixture stops them. */
function printSessionOnFailure({ machine, readSession, sessionId }: Readonly<{ sessionId: string;
  machine: Readonly<{ daemon: Parameters<typeof readDaemonDiagnostics>[0] }>; readSession: () => ReturnType<typeof fetchSessionV2> }>) {
  onTestFinished(async ({ task }) => {
    if (task.result?.state !== 'fail') return;
    const { active, latestTurnStatus, pendingCount, pendingActivationAuthorization } = await readSession();
    console.error(`Session ${sessionId}`, JSON.stringify({ active, latestTurnStatus, pendingCount, pendingActivationAuthorization }));
    console.error(await readDaemonDiagnostics(machine.daemon));
  });
}

/** The Ask a person's Agent waits on before it writes. */
async function waitForWriteAsk(person: Pick<Awaited<ReturnType<typeof shareMachineWithMember>>['member'], 'readSessionCrypto'>, sessionId: string) {
  let ask: Readonly<{ requestId: string; turnId: string }> | undefined;
  await waitFor(async () => {
    const { agentState } = await person.readSessionCrypto(sessionId, { includeAgentState: true });
    const requests = agentState && typeof agentState === 'object' && 'requests' in agentState ? agentState.requests : null;
    if (!requests || typeof requests !== 'object') return false;
    for (const [requestId, request] of Object.entries(requests)) {
      if (request && typeof request === 'object' && 'tool' in request && request.tool === 'Write'
          && 'turnId' in request && typeof request.turnId === 'string') {
        ask = { requestId, turnId: request.turnId };
        return true;
      }
    }
    return false;
  }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'guest sees an Agent Write Ask with its turn' });
  if (!ask) throw new Error('Agent Write Ask did not identify its turn');
  return ask;
}

/** Waits until the Agent no longer waits on an Ask that was answered. */
async function waitForSettledAsk(person: Pick<Awaited<ReturnType<typeof shareMachineWithMember>>['member'], 'readSessionCrypto'>, sessionId: string,
  requestId: string) {
  await waitFor(async () => {
    const { agentState } = await person.readSessionCrypto(sessionId, { includeAgentState: true });
    const requests = agentState && typeof agentState === 'object' && 'requests' in agentState ? agentState.requests : null;
    return !requests || typeof requests !== 'object' || !(requestId in requests);
  }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'the answered Ask is settled at the Home' });
}

/** The process that runs a Session on an enrolled Machine, as its daemon recorded it. An ended runner's record can stay behind. */
async function readRunnerPid(homeDir: string, sessionId: string): Promise<number> {
  const directory = join(homeDir, 'tmp');
  for (const name of await readdir(directory, { recursive: true })) {
    if (!/daemon-sessions[^/\\]*[/\\][^/\\]+\.json$/u.test(name)) continue;
    const marker = JSON.parse(await readFile(join(directory, name), 'utf8')) as { happySessionId?: unknown; pid?: unknown };
    if (marker.happySessionId === sessionId && typeof marker.pid === 'number' && marker.pid > 1 && isRunning(marker.pid)) return marker.pid;
  }
  throw new Error(`No runner is recorded for Session ${sessionId}`);
}

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

async function startScopedMemberSession() {
  const shared = await shareMachineWithMember();
  const { accept, fixture, member, shareFull, socketMessages, start } = shared;
  await shareFull();
  const started = SessionSpawnNewActionResultV1Schema.parse(await accept(start(), 'Scoped Session start'));
  if (started.type !== 'success') throw new Error(`Scoped Session start failed: ${started.type}`);
  expect(socketMessages().some(message => {
    const authorization = ExternalActionExecutionAuthorizationV1Schema.safeParse(findSealedAuthorization(message.replace(/^\d+/u, '')));
    return authorization.success && authorization.data.binding.actionId === 'session.spawn_new'
      && authorization.data.binding.restrictedSessionSpawnCodec === true;
  })).toBe(true);
  const { sessionId } = started;
  const { baseUrl } = fixture.server;
  const token = member.auth.token;
  const readSession = () => fetchSessionV2(baseUrl, token, sessionId);
  const stop = async () => {
    await accept(member.executeAsPerson('session.stop', { sessionId }), 'Stop scoped Session');
    await waitFor(async () => !(await readSession()).active, { context: 'Scoped Session stopped at Home' });
  };
  return { ...shared, sessionId, baseUrl, token, readSession, stop };
}

it.each(['with start', 'after start'] as const)('stores the first accepted title on another person’s Full-share Machine (%s)', async (delivery) => {
  const { accept, fixture, grantMachine, member, owner, start, socketMessages } = await shareMachineWithMember(undefined, { openCode: true });
  await grantMachine('full');
  const prompt = 'Review the restricted workspace';
  const started = SessionSpawnNewActionResultV1Schema.parse(await accept(
    start('app', delivery === 'with start' ? { initialInput: { text: prompt } } : {}), 'Restricted start'));
  if (started.type !== 'success') throw new Error(`Restricted start returned ${started.type}`);
  const { sessionId } = started;
  expect(socketMessages().some(message => {
    const authorization = ExternalActionExecutionAuthorizationV1Schema.safeParse(findSealedAuthorization(message.replace(/^\d+/u, '')));
    return authorization.success && authorization.data.binding.actionId === 'session.spawn_new'
      && authorization.data.binding.restrictedSessionSpawnCodec === true
      && authorization.data.binding.sealsRequesterSignIn === true;
  })).toBe(true);
  if (delivery === 'after start') {
    await member.withPersonActionClient(async (_execute, composeMessage) => {
      expect(await composeMessage(sessionId, prompt)).not.toHaveProperty('errorCode');
    });
  }
  await fixture.assertSessionAgentOutput(member, sessionId, 'Answer to');
  await waitFor(async () => {
    expect(await member.readSessionMetadata(sessionId).then(readSessionTitleInMetadata)).toBe(prompt);
    return true;
  }, { context: 'saved display title' });
  const terminal = await member.actionsFromAccountCli();
  const listed = await terminal.execute('session.list', {});
  expect(listed).toMatchObject({ ok: true, result: { sessions: expect.arrayContaining([expect.objectContaining({ id: sessionId, title: prompt })]) } });
  await expect(owner.readSessionMetadata(sessionId)).rejects.toThrow();
});

it('keeps explicit Queue input pending without reopening a stopped scoped Session', async () => {
  const { accept, baseUrl, fixture, member, readSession, sessionId, stop, token } = await startScopedMemberSession();
  await accept(member.executeAsPerson('session.message.send', { sessionId, message: 'First turn before Queue' }), 'First turn');
  await fixture.assertSessionAgentOutput(member, sessionId);
  await stop();
  const localId = randomUUID();
  const requestedAction = { v: 1, kind: 'enqueue' } as const;
  const result = await accept(member.executeAsPerson('session.message.send', {
    sessionId, localId, message: 'Keep this queued until the next turn', requestedAction, reply: 'none',
  }), 'Queue input on stopped scoped Session');
  expect(result).toMatchObject({ status: 'accepted', localId });
  const pending = await listPendingQueueV2({ baseUrl, token, sessionId });
  expect(pending.status).toBe(200);
  expect(pending.data.pending).toEqual([expect.objectContaining({ localId, requestedAction, status: 'queued' })]);
  expect(await readSession()).toMatchObject({ active: false });
  expect(await fetchAllMessages(baseUrl, token, sessionId)).not.toContainEqual(expect.objectContaining({ localId }));
});

it.each(['plain', 'encrypted'] as const)('tells a guest that their access ended, and lets them go on in that Session when they have it again (%s)', async (mode) => {
  const { accept, accountIdOf, fixture, machine, member, owner, shareFull, start, vendor } = await shareMachineWithMember(undefined, { plain: mode === 'plain' });
  await shareFull();
  const started = SessionSpawnNewActionResultV1Schema.parse(await accept(start(), 'Full-share Start'));
  if (started.type !== 'success') throw new Error(`Full-share Start returned ${started.type}`);
  const { sessionId } = started;
  const readSession = () => fetchSessionV2(fixture.server.baseUrl, member.auth.token, sessionId);
  onTestFinished(async ({ task }) => {
    if (task.result?.state !== 'fail') return;
    // What held the end: the work the runner reported, and what the daemon did about the removal.
    const directory = join(machine.homeDir, 'logs');
    for (const name of (await readdir(directory)).filter(entry => entry.endsWith('.log'))) {
      const lines = (await readFile(join(directory, name), 'utf8')).split('\n').filter(line => /agentWork|Access-loss|machineAccessLoss|tuple mutation|SIGTERM|terminat|end reason|Runner exit|escalat/iu.test(line));
      console.error([`Session ${sessionId}, ${name}`, ...lines.slice(-40)].join('\n'));
    }
  });
  const send = async (message: string) => accept(member.executeAsPerson('session.message.send', { sessionId, message, reply: 'none' }), message);
  const answered = async (message: string) => waitFor(async () => {
    const session = await readSession();
    return session.active && session.pendingCount === 0 && session.latestTurnStatus === 'completed'
      && (await readFakeClaudeLogEvents(vendor.logPath)).some(event => JSON.stringify(event).includes(message));
  }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, intervalMs: 500, context: `the Agent answers: ${message}` });
  await send('First message');
  await answered('First message');

  // With access again the guest goes on in the same Session, with Resume or with a message alone.
  for (const road of ['Resume', 'a message']) {
    await accept(owner.executeAsPerson('machines.access.grant.remove', { ...machine.target,
      principal: { kind: 'account', accountId: accountIdOf(member) } }), 'Access removal');
    await waitFor(async () => !(await readSession()).active,
      { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, intervalMs: 500, context: 'the guest Session ends after the removal' });
    // The guest reads the Home's settled reason, with the runner's metadata as a fallback.
    await waitFor(async () => {
      const session = await readSession();
      const reason = session.lifecycleStateReason ?? (await member.readSessionMetadata(sessionId)).lifecycleStateReason;
      return reason === 'machine_access_withdrawn';
    }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, intervalMs: 500, context: 'the guest reads why the Session ended' });
    // The computer keeps no sign-in of somebody who has no access.
    await waitFor(async () => !(await readdir(machine.homeDir, { recursive: true })).some(path => path.includes('requester-session-credentials') && path.includes(sessionId)),
      { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, intervalMs: 500, context: 'the saved sign-in is gone' });

    await shareFull();
    if (road === 'Resume') await accept(member.executeAsPerson('session.open', { sessionId, intent: 'resume' }), 'Resume after access came back');
    await send(`Go on with ${road}`);
    await answered(`Go on with ${road}`);
  }
  const processes = (await readFakeClaudeLogEvents(vendor.logPath)).filter(({ type, mode: kind }) => type === 'invocation' && kind === 'sdk');
  expect(processes).toHaveLength(3);
});

it("works on another person's Machine with only the sign-in made for that Machine", async () => {
  const { fixture, owner, member, machine, accept, shareFull, start, takeSentActions, socketMessages, carriesSignIn, testDir, operationReads, vendor, accountIdOf, grantMachine } =
    await shareMachineWithMember(undefined, { observeSignInCustody: true });
  const readVendorCustody = await observeVendorCustody(vendor, accountIdOf(member));
  // A Machine paired the ordinary way: its owner never signed its keys.
  const registration = JSON.parse(await readFile(join(machine.homeDir, 'servers', machine.cliServerId, 'machine-registration.json'), 'utf8')) as {
    confirmedByServer?: boolean; installationBindingByMachineId?: Record<string, unknown> };
  expect([registration.confirmedByServer, registration.installationBindingByMachineId?.[machine.target.machineId]]).toEqual([true, undefined]);
  const foreignRecipient = await readPacketRecipient(machine, fixture.serverId);
  const proxy = fixture.requestProxy!;
  const memberAccount = accountIdOf(member);
  const accountValues: ForbiddenValue[] = [
    ...[member.auth.token, member.credentials.token, member.uiCredentials.token, member.terminal.token].map(text => ({ kind: 'device sign-in', text })),
    ...(['base64', 'base64url'] as const).flatMap(encoding => [
      { kind: 'recovery secret', text: encodeBase64(member.auth.accountSigningSeed, encoding) },
      { kind: 'content root', text: encodeBase64(deriveAccountContentRootV2(member.auth.accountSigningSeed), encoding) },
      { kind: 'private Account key', text: encodeBase64(member.auth.accountMachineKey, encoding) },
      { kind: 'private Account signing key', text: encodeBase64(deriveAccountSigningSeedV2(member.auth.accountSigningSeed), encoding) },
      { kind: 'private Account X-Wing seed', text: encodeBase64(deriveAccountXWingSeedV1(deriveAccountContentRootV2(member.auth.accountSigningSeed)), encoding) },
    ]),
  ];
  const minted = new Set<string>();
  const takeRequests = () => {
    for (const request of proxy.entries()) {
      if (request.path !== ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1 || request.statusCode !== 200) continue;
      if (!request.responseBody?.complete) throw new Error('Home did not capture its Machine sign-in response');
      const token = AccountSignInForOtherComputerOutputSchema.safeParse(JSON.parse(request.responseBody.text)).data?.token;
      if (!token) throw new Error('Home Machine sign-in response has an unexpected shape');
      minted.add(token);
      const bearer = request.headers.authorization;
      if (typeof bearer === 'string' && bearer.startsWith('Bearer ')) {
        const token = bearer.slice(7);
        if (!readOtherComputerSignIn(decodeJwtPayload(token))) accountValues.push({ kind: 'device sign-in', text: token });
      }
    }
    for (const request of proxy.entries()) {
      if (ACTION_PATH.test(request.path) && request.body?.complete) {
        assertNoAccountValues(request.body.text, accountValues, `${request.path.split('/').at(-1)} request body`);
      }
    }
    return takeSentActions();
  };
  await shareFull();
  const started = SessionSpawnNewActionResultV1Schema.parse(await accept(start(), 'Session start').finally(() => readVendorCustody('session.spawn_new')));
  if (started.type !== 'success') throw new Error(`Session start failed: ${started.type}`);
  const { sessionId } = started;
  // Both observations must see this start before its sealed contents are checked below.
  expect(takeRequests(), 'session.spawn_new: Home request observed').toContainEqual({ actionId: 'session.spawn_new', carriesSignIn: false });
  expect(socketMessages().filter(message => /requesterAccountContext/u.test(message)).length, 'session.spawn_new: socket packet observed').toBeGreaterThan(0);

  // The host's private file is the handoff to the Happier runner.
  const custodyPath = requesterSessionCredentialPath({ happyHomeDir: machine.homeDir, sessionId,
    attribution: { serverId: machine.cliServerId } });
  const custodyText = await readPrivateOwnerFile(custodyPath).catch(() => '');
  expect(Boolean(custodyText), 'session.spawn_new: private Happier runner custody file').toBe(true);
  assertNoAccountValues(custodyText, accountValues, 'session.spawn_new runner custody file');
  const held = CustodySchema.safeParse(JSON.parse(custodyText)).data;
  expect(Boolean(held), 'session.spawn_new: runner custody record shape').toBe(true);
  expect(held?.attribution.accountId === memberAccount && held?.sessionId === sessionId,
    'session.spawn_new: runner custody attribution').toBe(true);
  expect(Boolean(held?.credentials.encryption ?? held?.credentials.rotatedContent), 'session.spawn_new: runner custody private Account material').toBe(false);
  const heldSignIn = held?.credentials.token;
  expect(heldSignIn !== undefined && minted.has(heldSignIn), 'session.spawn_new: runner custody Home-issued sign-in').toBe(true);
  expect(heldSignIn !== undefined && readOtherComputerSignIn(decodeJwtPayload(heldSignIn))?.machineId === machine.target.machineId,
    'session.spawn_new: runner custody Machine binding').toBe(true);

  console.info('R36G_STAGE session.spawn_new: runner custody contains only the Home-issued Machine sign-in');

  // Ordinary text needs nothing from that Machine: the Home keeps it for the Session, and its Agent answers.
  await accept(member.executeAsPerson('session.message.send', { sessionId, message: 'hello' }), 'Text');
  await fixture.assertSessionAgentOutput(member, sessionId).finally(() => readVendorCustody('session.message.send'));
  expect(new Set((await readVendorCustody('session.message.send')).map(({ place }) => place)), 'foreign Claude launch and input were observed').toEqual(new Set(['environment', 'arguments', 'stdin']));

  const workflowRunId = randomUUID();
  const execution = await member.executeAsPerson('execution.run.start', { sessionId, intent: 'delegate',
    backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: 'Report ready.', permissionMode: 'read_only',
    retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' }).finally(() => readVendorCustody('execution.run.start'));
  expect(execution.ok, `execution.run.start: ${execution.ok ? 'started' : execution.errorCode}`).toBe(true);
  const runId = execution.ok && ExecutionRunStartResponseSchema.safeParse(execution.result).data?.runId;
  if (!runId) throw new Error('execution.run.start: member did not receive a Run id');
  const readRun = await member.executeAsPerson('execution.run.get', { sessionId, runId });
  expect(readRun.ok, 'execution.run.get: member can read the started Run').toBe(true);
  await waitFor(async () => (await readVendorCustody('execution.run.start')).some(({ runPrompt }) => runPrompt),
    { failFast: true, timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'execution.run.start: the foreign Agent received the Run prompt' });
  console.info('R36G_STAGE execution.run.start: member read the Run and vendor inputs were checked');
  const workflow = await member.executeAsPerson('workflow.run.start', { runId: workflowRunId, executionTarget: { kind: 'session' },
    source: { kind: 'inline', definition: { version: 1, inputs: [], blocks: [
      { kind: 'action', id: 'list', actionId: 'machines.list', input: {} }] } } },
  { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId,
    project: { machineId: machine.target.machineId, directory: machine.workspaceDir } } });
  expect(workflow.ok, `workflow.run.start: ${workflow.ok ? 'started' : workflow.errorCode}`).toBe(true);
  const memberWorkflow = await member.executeAsPerson('workflow.run.get', { runId: workflowRunId });
  expect(memberWorkflow.ok, 'workflow.run.get: member owns the Workflow Run').toBe(true);
  if (memberWorkflow.ok) {
    const run = WorkflowRunGetResultV1Schema.safeParse(memberWorkflow.result).data?.run;
    expect(run?.ownerAccountId === memberAccount, 'workflow.run.get: owner Account').toBe(true);
  }
  const ownerWorkflow = await owner.executeAsPerson('workflow.run.get', { runId: workflowRunId });
  expect(ownerWorkflow.ok ? 'ok' : ownerWorkflow.errorCode, 'workflow.run.get: Machine owner').toBe('run_not_found');
  console.info('R36G_STAGE workflow.run.get: member owns the Workflow Run, Machine owner receives run_not_found');
  await scanMachineHome(machine.homeDir, accountValues);

  const outcomes: string[] = [];
  const record = (label: string, result: Readonly<{ ok: boolean; errorCode?: string }>) =>
    outcomes.push(`${label}: ${result.ok ? 'ok' : result.errorCode}`);
  // The member's own Agent on their own Machine asks for the same Session.
  const ownAgentDir = join(testDir, 'member-agent');
  await mkdir(ownAgentDir, { recursive: true });
  const ownAgent = await createIsolatedFakeClaudeControlShim({ testDir: ownAgentDir, captureEnvironmentKeys: [], logFullStdin: false });
  const own = await fixture.enrollDaemon(member, { env: { ...AUTOMATIONS, HAPPIER_CLAUDE_PATH: ownAgent.executablePath } });
  // Starting a Session on their own Machine takes the member's sign-in to their own installation, which is not a handover.
  // Set that one start aside, and check every Action and socket message before and after it.
  takeRequests();
  // Socket messages are grouped by stream, not time, so the own start's messages are what it added, counted as a multiset.
  const beforeOwnStart = new Map<string, number>();
  for (const message of socketMessages()) beforeOwnStart.set(message, (beforeOwnStart.get(message) ?? 0) + 1);
  const ownSession = await fixture.assertKnownGoodSessionControl(member, own);
  expect(takeSentActions().filter(action => action.carriesSignIn).map(action => action.actionId), 'Own Session start: sign-in Action').toEqual(['session.spawn_new']);
  const ownStartMessages = socketMessages().filter(message => {
    const seen = beforeOwnStart.get(message) ?? 0;
    if (seen === 0) return true;
    beforeOwnStart.set(message, seen - 1);
    return false;
  });
  // That sign-in went to the member's own Machine, and none of it to the owner's.
  const ownStartSignIns = ownStartMessages.filter(carriesSignIn);
  expect(ownStartSignIns.length, 'Own Session start: sign-in observed').toBeGreaterThan(0);
  for (const message of ownStartSignIns) {
    expect(readSealedAction(message)?.binding.machineId === own.target.machineId, 'Own Session start: receiving Machine').toBe(true);
    expect(message.includes(machine.target.machineId), 'Own Session start: foreign Machine').toBe(false);
  }
  console.info('R36G_STAGE session.spawn_new: member’s own sign-in stayed on their own Machine');
  for (const [actionId, input] of [['execution.run.list', { sessionId }], ['session.message.send', { sessionId, message: 'from my Agent' }]] as const) {
    record(`Agent ${actionId}`, await fixture.executeSessionMcpAction(member,
      { sessionId: ownSession.sessionId, logPath: ownAgent.logPath }, actionId, input, { waitForTerminal: false }));
  }

  // One Action of each kind, from an app that stays open. Some may be refused; none may hand over the sign-in.
  const kinds: readonly (readonly [ActionId, Record<string, unknown>])[] = [
    ['session.message.send', { sessionId, message: 'hello again' }],
    ['session.message.send', { sessionId, message: 'answer me', reply: 'wait', timeoutSeconds: 30 }],
    ['session.events.get', { sessionId }],
    ['execution.run.list', { sessionId }],
    ['session.goal.set', { sessionId, objective: 'Ship it' }],
    ['session.permission_mode.set', { sessionId, permissionMode: 'read-only' }],
    ['session.fork', { sessionId }],
    ['session.open', { sessionId, intent: 'resume' }],
    ['session.stop', { sessionId }],
  ];
  await member.withPersonActionClient(async execute => {
    for (const [actionId, input] of kinds) record(actionId, await execute(actionId, input));
  });
  // The last one comes from an app opened afresh.
  record('session.delete', await member.executeAsPerson('session.delete', { sessionId }));

  expect(outcomes, outcomes.join('\n')).toContain('session.message.send: ok');
  expect(outcomes, 'session.message.send: later member Action').toContain('session.message.send: ok');
  takeRequests();
  await readVendorCustody('session.delete');
  const delivered = [...socketMessages()];
  for (const message of ownStartMessages) {
    const index = delivered.indexOf(message);
    expect(index, 'Own Session start: recorded message').toBeGreaterThanOrEqual(0);
    delivered.splice(index, 1);
  }
  const ownRecipient = await readPacketRecipient(own, fixture.serverId);
  let openedReads = 0;
  let foreignSignIns = 0;
  for (const message of delivered) {
    const authorization = readSealedAction(message);
    const action = authorization?.binding.actionId ?? 'Socket message';
    assertNoAccountValues(message, accountValues, `${action} wire payload`);
    if (!authorization?.requesterAccountContext) continue;
    expect([machine.target.machineId, own.target.machineId].includes(authorization.binding.machineId),
      `${action}: receiving Machine is enrolled in the fixture`).toBe(true);
    const recipient = authorization.binding.machineId === own.target.machineId ? ownRecipient : foreignRecipient;
    const open = { ...recipient, authorization, includeInvocation: true as const };
    const managed = openManagedControllerActionCodecV1(open);
    const requester = managed ? null : openExternalActionRequesterAccountContextV1({ ...open, purpose: { kind: 'external_action' } });
    expect(Boolean(managed ?? requester), `${action}: opened requester packet`).toBe(true);
    assertNoAccountValues(JSON.stringify(managed ?? requester), accountValues, `${action} opened packet`);
    if (authorization.binding.requesterOperationRead === true) {
      expect(Boolean(managed && !managed.restrictedSessionBirth?.credentials), `${action}: operation read transport key`).toBe(true);
      openedReads += 1;
      continue;
    }
    const token = managed?.restrictedSessionBirth?.credentials?.token ?? requester?.credentials.token;
    expect(Boolean(requester?.secretAnswer), `${action}: unrequested saved secret`).toBe(false);
    if (!token) continue; // The strict managed codec carries no credential outside a Session birth.
    expect(readAccountIdFromToken(token) === memberAccount, `${action}: requester sign-in Account`).toBe(true);
    expect(recipient === foreignRecipient && readOtherComputerSignIn(decodeJwtPayload(token))?.machineId === recipient.machineId,
      `${action}: requester sign-in Machine binding`).toBe(true);
    expect(minted.has(token), `${action}: Home-issued Machine sign-in`).toBe(true);
    foreignSignIns += 1;
  }
  expect(foreignSignIns, 'Computer-bound sign-ins in foreign daemon RPC').toBeGreaterThan(0);
  expect(openedReads, 'Operation reads opened on their recipient Machines').toBe(operationReads());
  await scanMachineHome(machine.homeDir, accountValues);
  console.info('R36G_STAGE full: foreign RPC, Happier runner file, vendor Agent and later Actions checked');

  await grantMachine('restricted');
  const before = new Set(socketMessages());
  await start(); // Inspect the packet independently of the Action outcome.
  const packets = socketMessages().filter(message => !before.has(message)).flatMap(message => {
    assertNoAccountValues(message, accountValues, `Restricted grant session.spawn_new wire payload`);
    const authorization = readSealedAction(message);
    return authorization?.binding.actionId === 'session.spawn_new' && authorization.binding.machineId === machine.target.machineId
      ? [authorization] : [];
  });
  const action = `Restricted grant session.spawn_new`;
  expect(packets.length, `${action}: delivered packet`).toBeGreaterThan(0);
  for (const authorization of packets) {
    expect(authorization.binding.sealsRequesterSignIn, `${action}: signed sign-in seal`).toBeUndefined();
    const opened = openManagedControllerActionCodecV1({ ...foreignRecipient, authorization, includeInvocation: true });
    if (!opened) throw new Error(`${action}: could not open packet`);
    expect(Boolean(opened?.restrictedSessionBirth?.credentials), `${action}: Account sign-in`).toBe(false);
    assertNoAccountValues(JSON.stringify(opened), accountValues, `${action} opened packet`);
  }
  takeRequests();
  console.info(`R36G_STAGE restricted grant: no signed seal and no credentials in the opened packet`);
});

it('runs the member\'s own Before check once, before the start reaches the Home, and signs that rule into it', async () => {
  let checkFile: string | undefined;
  const checkedAtMint: boolean[] = [];
  const { fixture, member, machine, accept, shareFull, start } = await shareMachineWithMember(() => {
    if (checkFile) checkedAtMint.push(existsSync(checkFile));
  });
  await shareFull();
  // The rule and its check belong to the member and run on the member's own Machine.
  const own = await fixture.enrollDaemon(member, { env: AUTOMATIONS });
  checkFile = join(own.workspaceDir, 'start-check.txt');
  const rule = WorkflowTriggerWriteResultV1Schema.parse(await accept(member.executeAsPerson('workflow.trigger.add', {
    actionApproval: 'automatic', project: { machineId: own.target.machineId, directory: own.workspaceDir },
    target: { kind: 'inline', definition: { version: 1, inputs: [], blocks: [
      { kind: 'action', id: 'check', actionId: 'machines.command.run',
        input: { command: { kind: 'literal', value: 'echo CHECKED >> start-check.txt' } } },
    ] } },
    trigger: { kind: 'action', phase: 'before', mode: 'wait', onFailure: 'refuse', enabled: true, actionIds: ['session.spawn_new'] },
  }), 'Before rule'));

  const started = SessionSpawnNewActionResultV1Schema.parse(await accept(start(), 'Checked start'));
  expect(started).toMatchObject({ type: 'success' });

  // One start was signed, only after the check had written its file, and it names exactly this rule.
  expect(checkedAtMint).toEqual([true]);
  // The Machine doesn't run the rule again: the check appends a line each time it runs.
  expect((await readFile(checkFile, 'utf8')).trim().split(/\r?\n/u)).toEqual(['CHECKED']);
  const signed = fixture.requestProxy!.entries().filter(request => request.path === START_MINT)
    .map(request => ExternalActionExecutionAuthorizationV1Schema.parse(JSON.parse(request.responseBody?.text ?? 'null')).binding);
  expect(signed).toMatchObject([{ machineId: machine.target.machineId, restrictedSessionSpawnCodec: true, restrictedSpawnBeforeActionSelection: [
    { automationId: rule.set.automationId, triggerId: rule.triggerId, triggerRevision: rule.triggerRevision },
  ] }]);
});

it.each(['encrypted after recovery-key replacement', 'encrypted Restricted', 'plain Restricted'] as const)('starts a member’s own Agent and launch profile on that Machine (%s)', async mode => {
  const plain = mode === 'plain Restricted';
  const restricted = mode !== 'encrypted after recovery-key replacement';
  const { fixture, workspace, member, machine, accept, grantMachine, accountIdOf } = await shareMachineWithMember(undefined, { plain });
  const rotated = plain ? undefined : await rotateTestAccountRecoveryKey({ serverUrl: fixture.server.baseUrl, serverId: fixture.serverId,
    accountId: accountIdOf(member), token: member.auth.token, recoverySecret: member.auth.accountSigningSeed });
  await grantMachine(mode === 'encrypted after recovery-key replacement' ? 'full' : 'restricted');

  const uiInput = { serverUrl: fixture.actionServerApiUrl, addressAnchorUrl: fixture.server.baseUrl,
    credentials: rotated?.credentials ?? member.uiCredentials };
  let ui = await connectUiActionClient(uiInput);
  onTestFinished(() => ui.close());
  await waitFor(() => ui.isAccountReady() && ui.isMachineActive(machine.target.machineId), { context: 'rotated member sign-in' });
  const executeAsPerson = (actionId: ActionId, input: unknown) => ui.executeConfirmed(actionId, input, { surface: 'ui', authority: 'present_user',
    actionCaller: { kind: 'host' }, serverId: ui.serverId, serverIdentityId: fixture.serverId, actionRequestId: randomUUID() });
  const act = (actionId: ActionId, input: unknown) => accept(executeAsPerson(actionId, input), actionId);

  // What the member selects lives only in their Account. The Machine's owner has none of it.
  const saveSecret = async (name: string, value: string) => PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(
    await act('secrets.create', { name, kind: 'token', value }));
  const selected = await saveSecret('Selected', 'selected-secret-value');
  await saveSecret('Not selected', 'unselected-secret-value');
  const observedPath = join(workspace.path, 'agent-environment.json');
  const agentPath = join(workspace.path, 'member-agent.mjs');
  const stubPath = fileURLToPath(new URL(restricted
    ? '../../fixtures/acp-stub-provider/private-controls.mjs' : '../../fixtures/acp-stub-provider/acp-stub-provider.mjs', import.meta.url));
  await writeFile(agentPath, `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(observedPath)}, JSON.stringify({ mode: process.env.MEMBER_AGENT_MODE, region: process.env.MEMBER_REGION, token: process.env.MEMBER_AGENT_TOKEN }));
await import(${JSON.stringify(pathToFileURL(stubPath).href)});
`);
  const now = Date.now();
  const agent = AcpBackendDefinitionV1Schema.parse({ id: 'member-agent', name: 'member-agent', title: 'Member Agent',
    launch: { kind: 'command', command: process.execPath, args: [agentPath] }, createdAt: now, updatedAt: now,
    env: { MEMBER_AGENT_MODE: { t: 'literal', v: 'from-agent-entry' }, MEMBER_AGENT_TOKEN: { t: 'savedSecret', secretId: selected.secretRef } } });
  await act('agents.acp.backends.upsert', { backend: agent });
  const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: randomUUID(), name: 'Member profile', createdAt: now, updatedAt: now,
    extraEnvironmentVariables: [{ name: 'MEMBER_REGION', value: 'from-launch-profile' }] });
  await act('launch_profiles.create', { profile, expectedRevision: 'absent' });

  const updatedAtMs = Date.now();
  const started = SessionSpawnNewActionResultV1Schema.parse(await accept(joinSessionStart({ executeAsPerson }, machine.target.serverId, await executeAsPerson('session.spawn_new', {
    executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
    agentTarget: { kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: agent.id }, profileId: profile.id,
    permissionMode: 'read-only', approvalProfileId: null,
    configuration: { mode: { value: null, updatedAtMs }, model: { value: null, updatedAtMs, selectionSource: 'explicit' },
      permissionIntent: { value: 'read-only', updatedAtMs }, options: {} },
    connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
  })), 'Custom Agent start'));
  if (started.type !== 'success') throw new Error(`Custom Agent start failed: ${JSON.stringify(started)}`);
  expect(await ui.submitSessionMessage(started.sessionId, 'hello')).not.toHaveProperty('errorCode');
  await waitFor(async () => Boolean(await readFile(observedPath, 'utf8').catch(() => null)), { context: 'the member Agent process' });
  expect(JSON.parse(await readFile(observedPath, 'utf8'))).toEqual({ mode: 'from-agent-entry', region: 'from-launch-profile', token: 'selected-secret-value' });

  if (restricted) {
    const { sessionId } = started;
    const opened = await ui.openSession(sessionId);
    let closeOpened = opened.close;
    onTestFinished(() => closeOpened());
    await waitFor(() => opened.text().includes('agent choices local-small/local-ask/summary'), { context: 'the first ACP reply' });
    const controls = await opened.mountRunningAgentControls();
    let closeControls = controls.close;
    onTestFinished(() => closeControls());
    await waitFor(() => controls.read().catalog?.sessionConfigOptionsV1 != null, { context: 'the first running Agent catalog in the App' });
    const { catalog } = controls.read();
    expect(catalog).toMatchObject({
      sessionModelsV1: { currentModelId: 'local-small', availableModels: expect.arrayContaining([expect.objectContaining({ id: 'local-large', name: 'Private Large' })]) },
      sessionModesV2: { currentModeId: 'local-ask', availableModes: expect.arrayContaining([expect.objectContaining({ id: 'local-write', name: 'Private Write' })]) },
      sessionConfigOptionsV1: { configOptions: [expect.objectContaining({ id: 'detail', name: 'Private Detail', currentValue: 'summary' })] },
    });
    const model = catalog?.sessionModelsV1?.availableModels.find(row => row.name === 'Private Large');
    const sessionMode = catalog?.sessionModesV2?.availableModes?.find(row => row.name === 'Private Write');
    const option = catalog?.sessionConfigOptionsV1?.configOptions.find(row => row.name === 'Private Detail');
    const choice = option?.options?.find(row => row.name === 'Verbose');
    if (!model || !sessionMode || !option || !choice) throw new Error('Expected all three choices from the member Agent');
    await act('session.model.set', { sessionId, modelId: model.id, providerConnectionId: null, applyTiming: 'next_prompt' });
    await act('session.mode.set', { sessionId, modeId: sessionMode.id });
    await act('session.config_option.set', { sessionId, configId: option.id, valueId: choice.value });
    const sent = await ui.submitSessionMessage(sessionId, 'use my choices');
    expect(sent).not.toHaveProperty('errorCode');
    if (!sent.localId) throw new Error('Send did not return the member input ID');
    await waitFor(() => {
      const current = controls.read();
      expect(current).toMatchObject({ status: 'in_progress', turnInputId: sent.localId });
      return true;
    }, { context: 'the running Agent begins the member’s Send' });
    const expectedCurrent = {
      sessionModelsV1: { currentModelId: 'local-large' },
      sessionModesV2: { currentModeId: 'local-write' },
      sessionConfigOptionsV1: { configOptions: [expect.objectContaining({ currentValue: 'verbose' })] },
    };
    await waitFor(() => {
      expect(controls.read()).toMatchObject({ status: 'in_progress', turnInputId: sent.localId, catalog: expectedCurrent });
      return true;
    }, { context: 'the App shows all three values reported by the running Agent before the turn ends' });
    await controls.close();
    opened.close();
    await ui.close();
    ui = await connectUiActionClient(uiInput);
    await waitFor(() => ui.isAccountReady(), { context: 'the reloaded member App' });
    const reopened = await ui.openSession(sessionId);
    closeOpened = reopened.close;
    const reloadedControls = await reopened.mountRunningAgentControls();
    closeControls = reloadedControls.close;
    await waitFor(() => reloadedControls.read().catalog?.sessionConfigOptionsV1?.configOptions[0]?.currentValue === 'verbose',
      { context: 'the reloaded App shows the applied catalog' });
    expect(reloadedControls.read().catalog).toMatchObject(expectedCurrent);
    await act('session.stop', { sessionId });
    await waitFor(async () => !(await reopened.status()).active, { context: 'the stopped member Session' });
  }

  // The packet this start sent through the Home opens only with the installation's post-quantum key.
  const sent = fixture.requestProxy?.entries().find(entry => entry.path === START_PATH && entry.body?.complete);
  if (!sent?.body) throw new Error('The app did not send its start through the Home');
  const { envelope, executionAuthorization: authorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(sent.body.text));
  if (!authorization) throw new Error('The start omitted its signed authorization');
  if (!rotated) {
    if (envelope.v !== 1) throw new Error('The plain start did not send readable input');
    expect(envelope.startValues).toMatchObject({ agent: { id: agent.id }, launchProfile: { id: profile.id } });
    expect(JSON.stringify(envelope.startValues).includes('selected-secret-value')).toBe(false);
    expect(JSON.stringify(envelope.startValues).includes('unselected-secret-value')).toBe(false);
    expect(JSON.stringify(envelope.startValues).includes(selected.secretRef)).toBe(false);
    expect(authorization.requesterAccountContext).toBeUndefined();
    return;
  }
  const stored = JSON.parse(await readFile(join(machine.homeDir, 'installation-identity.json'), 'utf8')) as { xWingSeed: string };
  const { xWingSeed, ...identity } = stored;
  const installation = MachineInstallationIdentityV1Schema.parse(identity);
  const input = { authorization, machineId: machine.target.machineId, installationId: installation.installationId,
    serverIdentityId: fixture.serverId, includeInvocation: true as const };
  const opened = openManagedControllerActionCodecV1({ ...input, installationXWing: {
    recipient: await createXWingDraft11Recipient(decodeBase64(xWingSeed, 'base64url')), kem: await loadXWingDraft11() } });
  expect(opened?.startValues).toMatchObject({ agent: { id: agent.id }, launchProfile: { id: profile.id } });
  const packet = JSON.stringify(opened);
  for (const [fact, value] of Object.entries({ 'sign-in': rotated.credentials.token, 'unselected secret': 'unselected-secret-value',
    'selected secret': 'selected-secret-value', 'secret reference': selected.secretRef })) {
    expect(packet.includes(value), `the packet holds the ${fact}`).toBe(false);
  }
  for (const [fact, value] of Object.entries({ 'recovery key': rotated.secret, 'recovery locator': rotated.locator,
    'content root': rotated.contentRoot, 'Account content key': member.auth.accountMachineKey })) {
    for (const encoding of ['base64', 'base64url'] as const) {
      expect(packet.includes(encodeBase64(value, encoding)), `the packet holds the ${fact}`).toBe(false);
    }
  }
});
