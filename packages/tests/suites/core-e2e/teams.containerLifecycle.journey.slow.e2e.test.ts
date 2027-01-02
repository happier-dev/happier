import { readIndexedBundledDeclarationManifest } from '../../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, type TestContext } from 'vitest';
import { connectUiActionClient, installBundledPluginUiDeclarationsForTests, mountUiManagedMachineDetail } from '@happier-tests/ui-action-client';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { TeamCreationResultV1Schema, TeamsPageV1Schema } from '@happier-dev/protocol/teams/projections';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { DaemonAgentInstallStartResponseSchema } from '@happier-dev/protocol/daemon/agent-install-jobs';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ProviderConnectionIdSchema, normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers';
import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { createPersonalSessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { MachinePresetActionOutputSchemasV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { ManagedMachinePresetRecipientCensusResultV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { createManagedMachinePresetAcquireOverrideV1, sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { ManagedAcceptedV1Schema, ManagedDeleteOutputV1Schema, ManagedListOutputV1Schema, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ActionOperationGetV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { projectBundledPluginUiDeclaration } from '../../../../apps/cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';
import { openResourceDataKeyEnvelope, readOwnAccountXWingPublicKey } from '../../../../apps/cli/src/api/encryption/resourceDataKey';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createTestAccountRecoveryAuth } from '../../src/testkit/auth';
import { buildTestAccountCliAuthCredentials } from '../../src/testkit/cliAuth';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { repoRootDir } from '../../src/testkit/paths';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { sleep, waitFor, waitForApi } from '../../src/testkit/timing';

let fixture: TeamSetupFFixture | undefined;
let postgres: Awaited<ReturnType<typeof startDatabaseWorkbenchPostgres>> | undefined;
let testDir: string;
let restoreDeclarations: (() => void) | undefined;
const ownedContainerIds = new Set<string>();
const ownedManagedIds = new Set<string>();

beforeEach(async () => {
  testDir = await mkdtemp(join(tmpdir(), 'teams-container-lifecycle-journey-'));
  console.info(`[TH.J5.fixture] ${testDir}`);
  const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(resolve(repoRootDir(),
    'apps/cli/assets/bundled-plugin-manifests/devcontainer.json')));
  restoreDeclarations = installBundledPluginUiDeclarationsForTests([await projectBundledPluginUiDeclaration({
    packageName: '@happier-dev/plugins-devcontainer', packageVersion: manifest.version, manifest, artifactGraphs: [],
  })]);
  const guestHomeHost = execFileSync('docker', ['network', 'inspect', 'bridge',
    '--format', '{{(index .IPAM.Config 0).Gateway}}'], { encoding: 'utf8' }).trim();
  if (!guestHomeHost) throw new Error('The Docker bridge has no Home ingress address');
  postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  fixture = await startTeamSetupFFixture({ testDir, dbProvider: 'postgres', observeActionRequests: true,
    guestReachableHome: { host: guestHomeHost },
    serverEnv: { DATABASE_URL: postgres.homeDatabaseUrl, HAPPIER_DEV_GUEST_CLI_EXPORT: '1',
      HAPPIER_FEATURE_PROVIDERS__ENABLED: '1' } });
}, 0);

afterEach(async () => {
  try {
    await fixture?.stop();
  } finally {
    try {
      for (const managedId of ownedManagedIds) {
        const ids = execFileSync('docker', ['ps', '--all', '--filter', `label=happier.managed-machine=${managedId}`,
          '--format', '{{.ID}}'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
        for (const id of ids) ownedContainerIds.add(id);
      }
      // These exact IDs were observed after this journey's acquire, never a
      // controller-wide or label-wide cleanup of another journey's resources.
      for (const containerId of ownedContainerIds) {
        if (spawnSync('docker', ['inspect', containerId], { stdio: 'ignore' }).status === 0) {
          execFileSync('docker', ['rm', '--force', containerId], { stdio: 'pipe' });
        }
      }
      for (const managedId of ownedManagedIds) {
        expect(execFileSync('docker', ['ps', '--all', '--filter', `label=happier.managed-machine=${managedId}`,
          '--format', '{{.ID}}'], { encoding: 'utf8' }).trim()).toBe('');
      }
    } finally {
      ownedContainerIds.clear();
      ownedManagedIds.clear();
      try { await postgres?.stop(); } finally { restoreDeclarations?.(); }
    }
  }
}, 0);

const runContainerJourney = (checkProvider: boolean) => async ({ onTestFinished }: TestContext) => {
  if (!fixture) throw new Error('Team container lifecycle fixture did not start');
  const owner = await fixture.createAccount('lifecycle-owner');
  const member = await fixture.createAccount('lifecycle-member');
  const outsider = await fixture.createAccount('lifecycle-outsider');
  try { await fixture.claimHomeOwner(owner); }
  catch (error) {
    const stderr = await readFile(join(fixture.server.dataDir, 'claim-owner.stderr.log'), 'utf8');
    throw new Error(`Fixture Home owner claim failed: ${stderr}`, { cause: error });
  }
  const ownerId = readAccountIdFromToken(owner.credentials.token);
  const memberId = readAccountIdFromToken(member.credentials.token);
  if (!ownerId || !memberId) throw new Error('Lifecycle fixture Account token identity is missing');
  const machine = await fixture.enrollDaemon(owner);
  // A real Session must work on this exact controller before offline and access
  // refusals count: authentication or fixture failure cannot satisfy the case.
  await fixture.assertKnownGoodSessionControl(owner, machine);
  console.info('[TH.J5.control] The controller created its known-good Session');
  const created = await owner.execute('teams.create', { v: 1, name: 'Container lifecycle',
    initialOwnerAccountId: ownerId, requestKey: randomUUID() },
  { presentUserConfirmation: { actionId: 'teams.create' } });
  expect(created, JSON.stringify(created)).toMatchObject({ ok: true });
  expect(fixture.takeRequestObservations()).toContainEqual({ method: 'POST', path: '/v1/teams/create', statusCode: 200 });
  if (!created.ok) throw new Error(created.errorCode);
  const team = TeamCreationResultV1Schema.parse(created.result);
  const memberCreate = await member.execute('teams.create', { v: 1, name: 'Member cannot create', requestKey: randomUUID() },
    { presentUserConfirmation: { actionId: 'teams.create' } });
  expect(memberCreate, JSON.stringify(memberCreate)).toMatchObject({ ok: false, errorCode: 'team_forbidden',
    details: { error: 'team_forbidden', details: { reason: 'managed_only' } } });
  expect(fixture.takeRequestObservations()).toContainEqual({ method: 'POST', path: '/v1/teams/create', statusCode: 403 });
  const missingOwner = await owner.execute('teams.create', { v: 1, name: 'Missing initial owner', requestKey: randomUUID() },
    { presentUserConfirmation: { actionId: 'teams.create' } });
  expect(missingOwner, JSON.stringify(missingOwner)).toMatchObject({ ok: false, errorCode: 'invalid_team_input',
    details: { error: 'invalid_team_input', details: { field: 'initialOwnerAccountId', reason: 'required' } } });
  expect(fixture.takeRequestObservations()).toContainEqual({ method: 'POST', path: '/v1/teams/create', statusCode: 400 });
  const afterRefusal = await owner.execute('teams.list', { v: 1, scope: 'administered', archived: 'active' });
  expect(afterRefusal, JSON.stringify(afterRefusal)).toMatchObject({ ok: true });
  if (!afterRefusal.ok) throw new Error(afterRefusal.errorCode);
  const teamsAfterRefusal = TeamsPageV1Schema.parse(afterRefusal.result);
  expect(teamsAfterRefusal.nextCursor).toBeNull();
  expect(teamsAfterRefusal.items.some(row => row.name === 'Missing initial owner')).toBe(false);
  expect(await owner.execute('teams.members.add', { v: 1, teamId: team.id, accountId: memberId,
    role: 'member', historyAccess: 'all_existing' },
  { presentUserConfirmation: { actionId: 'teams.members.add' } })).toMatchObject({ ok: true });
  expect(await member.execute('teams.get', { v: 1, teamId: team.id }))
    .toMatchObject({ ok: true, result: { id: team.id } });
  expect(await outsider.execute('teams.get', { v: 1, teamId: team.id }))
    .toMatchObject({ ok: false, errorCode: 'team_not_found' });

  const listed = await owner.execute('machines.list', { serverId: fixture.serverId });
  expect(listed, JSON.stringify(listed)).toMatchObject({ ok: true });
  if (!listed.ok) throw new Error(listed.errorCode);
  const outputSchema = getActionSpec('machines.list').outputSchema;
  if (!outputSchema) throw new Error('Machine list has no output schema');
  const inventory = outputSchema.parse(listed.result);
  if (!inventory || typeof inventory !== 'object' || !('items' in inventory) || !Array.isArray(inventory.items)) {
    throw new Error('Machine inventory did not contain its public items');
  }
  const controllerRow: unknown = inventory.items.find((row: unknown) => row && typeof row === 'object'
    && 'machineId' in row && row.machineId === machine.target.machineId);
  if (!controllerRow || typeof controllerRow !== 'object' || !('installationId' in controllerRow)
    || typeof controllerRow.installationId !== 'string') throw new Error('Controller installation is missing');
  const controller = { machineId: machine.target.machineId, installationId: controllerRow.installationId };
  const presetOwner = { kind: 'team' as const, teamId: team.id };
  const presetId = randomUUID();
  const response = await fetch(`${fixture.server.baseUrl}/v1/machines/presets/recipient-census`, {
    method: 'POST', headers: { Authorization: `Bearer ${owner.credentials.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ homeId: fixture.serverId, owner: presetOwner, controller }),
  });
  expect(response.status).toBe(200);
  const census = ManagedMachinePresetRecipientCensusResultV1Schema.parse(await response.json());
  if (census.kind !== 'ready') throw new Error(`Preset census refused: ${census.code}`);
  const guestHomeCa = fixture.guestHomeCaCertificatePath;
  if (!guestHomeCa) throw new Error('The delegated Docker guest needs the fixture Home public CA');
  const ca = (await readFile(guestHomeCa)).toString('base64');
  const content = { v: 1 as const, name: 'Member container', launch: {
    provider: { pluginId: 'happier.devcontainer', localId: 'devcontainer' }, schemaVersion: 1,
    name: 'Member container', choices: { runtime: 'docker', configuration: {
      // The native guest payload needs libatomic. Python serves the guest-only model fixture.
      kind: 'image', image: 'docker.io/library/buildpack-deps@sha256:5bac6b3020afcf0358de87990605d5dc4c3f060629381912266b9b9278375af3',
      setupScript: (checkProvider ? 'apt-get update && apt-get install -y --no-install-recommends libatomic1 python3 && ' : '')
        + `printf '%s' '${ca}' | base64 -d > /usr/local/share/ca-certificates/happier-fixture.crt && update-ca-certificates`,
    } },
  } };
  const sealed = await sealManagedMachinePresetContentV1({ presetId, teamId: team.id, homeId: fixture.serverId, mode: 'e2ee', content,
    actor: { accountId: ownerId, readXWingPublicKey: () => readOwnAccountXWingPublicKey(owner.credentials) },
    recipientCensus: census.recipients, randomBytes: length => new Uint8Array(randomBytes(length)) });
  const savedExecution = await owner.execute('machines.presets.create', { id: presetId, homeId: fixture.serverId,
    owner: presetOwner, controller, teamAcquireDelegated: true, contentEncryptionMode: 'e2ee', ...sealed },
  { presentUserConfirmation: { actionId: 'machines.presets.create' } });
  expect(savedExecution, JSON.stringify(savedExecution)).toMatchObject({ ok: true });
  if (!savedExecution.ok) throw new Error(savedExecution.errorCode);
  const saved = MachinePresetActionOutputSchemasV1['machines.presets.create'].parse(savedExecution.result);
  if (saved.kind !== 'saved') throw new Error(`Preset save refused: ${JSON.stringify(saved)}`);
  const recipientEnvelope = sealed.recipients.find(recipient => recipient.accountId === memberId)?.envelope;
  if (!recipientEnvelope) throw new Error('Member preset recipient envelope is missing');
  const presetDataKey = await openResourceDataKeyEnvelope({ credentials: member.credentials,
    dataEncryptionKey: recipientEnvelope.encryptedDataKey, purpose: 'machine-preset' });
  if (!presetDataKey) throw new Error('The member could not open the preset key');
  const presetContentOverride = createManagedMachinePresetAcquireOverrideV1({ presetId, mode: 'e2ee',
    projection: { content: sealed.content, recipientEnvelope }, dataKey: presetDataKey, enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' },
    randomBytes: length => new Uint8Array(randomBytes(length)) });
  if (!presetContentOverride) throw new Error('Member preset enrollment choices could not be sealed');
  const discovery = await fetch(`${fixture.server.baseUrl}/v1/features`);
  expect(discovery.status).toBe(200);
  const home = FeaturesResponseSchema.parse(await discovery.json()).homeConnectionDescriptor;
  if (!home) throw new Error('The fixture Home did not publish its connection descriptor');
  expect(home.homeServerIdentityId).toBe(fixture.serverId);
  const approver = checkProvider
    ? await createTestAccountRecoveryAuth(fixture.server.baseUrl, member.auth, member.terminalProofSuite) : null;
  const ui = await connectUiActionClient({ serverUrl: home.canonicalServerUrl,
    credentials: approver ? buildTestAccountCliAuthCredentials({ auth: approver, mode: 'legacy' }) : member.uiCredentials });
  let closeMemberApp: (() => Promise<void>) | undefined = ui.close;
  onTestFinished(() => closeMemberApp?.());
  expect(ui.serverId).toBe(fixture.serverId);
  const memberUiContext = () => ({ surface: 'ui' as const, authority: 'present_user' as const,
    actionCaller: { kind: 'host' as const }, serverId: ui.serverId, serverIdentityId: home.homeServerIdentityId,
    actionRequestId: randomUUID() });
  await ui.waitForPluginAccountAvailability();
  const acquired = await ui.executeConfirmed('machines.managed.acquire', { presetContentOverride, selection: {
    kind: 'preset', homeId: fixture.serverId, id: presetId, revision: saved.preset.revision,
  } }, memberUiContext());
  expect(acquired, JSON.stringify(acquired)).toMatchObject({ ok: true, result: { managedId: expect.any(String) } });
  if (!acquired.ok) throw new Error(acquired.errorCode);
  const acquiredOutput = ManagedAcceptedV1Schema.parse(acquired.result);
  const managedId = acquiredOutput.managedId;
  ownedManagedIds.add(managedId);
  const waitForOperation = async (operation: typeof acquiredOutput.operation, approveGuestEnrollment = false) => {
    if (!operation) return;
    let answeredTaskId: string | undefined;
    // The member can observe this managed resource through Home admission.
    // A direct Machine RPC would require visibility of the owner's controller.
    // The first image download can outlast one HTTP request, so ask again instead of holding a single one open.
    while (true) {
      const result = await ui.execute('action.operations.get', {
        serverId: fixture!.serverId, machineId: machine.target.machineId,
        managed: { homeId: fixture!.serverId, managedId }, operationId: operation.operationId,
        ...(approveGuestEnrollment ? { waitForTerminal: true, includeManagedPrompt: true } : {}),
      }, memberUiContext());
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
      if (!result.ok) throw new Error(`Managed operation unavailable: ${result.errorCode}`);
      const observed = ActionOperationGetV1ResponseSchema.parse(result.result);
      if (observed.kind !== 'found') throw new Error('The managed operation is no longer known');
      if (observed.operation.state !== 'accepted' && observed.operation.state !== 'running') return observed;
      const domain = observed.operation.domainRef;
      const task = domain?.kind === 'managedMachine' ? domain.bootstrapTask : undefined;
      if (approveGuestEnrollment && task?.prompt?.kind === 'auth.approveRemoteProvisioning' && task.id !== answeredTaskId) {
        const response = await ui.executeConfirmed('machines.managed.bootstrap.respond', {
          serverId: ui.serverId, homeId: fixture!.serverId, managedId, operationId: operation.operationId,
          taskId: task.id, purpose: 'approve', prompt: task.prompt, approved: true,
        }, memberUiContext());
        if (!response.ok) throw new Error(`The member's restricted enrollment answer was refused: ${response.errorCode}`);
        expect(response.result).toMatchObject({ taskId: task.id });
        answeredTaskId = task.id;
      }
      await sleep(2_000);
    }
  };
  const read = async () => {
    const result = await member.execute('machines.managed.list', { homeId: fixture!.serverId, presetId });
    if (!result.ok) throw new Error(`Member inventory: ${result.errorCode}`);
    return ManagedListOutputV1Schema.parse(result.result).machines.map(unwrapManagedMachineReadV1)
      .find(row => row.id === managedId);
  };
  const allocation = await waitForOperation(acquiredOutput.operation, checkProvider);
  const managed = await read();
  expect(managed?.allocation, JSON.stringify(allocation)).toBe('bound');
  expect(managed).toMatchObject({ enrollmentAccountId: memberId, custodianAccountId: ownerId });
  console.info('[TH.J5.container] The member-created container bound through the owner controller');
  if (!managed) throw new Error('Created container disappeared');
  const containerId = execFileSync('docker', ['ps', '--all', '--filter', `label=happier.managed-machine=${managedId}`,
    '--format', '{{.ID}}'], { encoding: 'utf8' }).trim();
  expect(containerId).not.toBe('');
  ownedContainerIds.add(containerId);

  if (checkProvider) {
    await verifyPersonalProvider();
    return;
  }

  // The real member UI consumes the same admitted resource. This is the
  // creator Delete regression: their controller is private to the Team owner.
  const screen = await mountUiManagedMachineDetail({ serverId: ui.serverId, managedId });
  try {
    await waitFor(() => screen.readControls().delete, { context: 'Creator Delete control on the member detail' });
    expect(screen.readControls()).toMatchObject({ stop: false, remove: false });
  } finally { await screen.close(); }

  const inspected = await owner.execute('machines.managed.inspect', { homeId: fixture.serverId, managedId });
  expect(inspected, JSON.stringify(inspected)).toMatchObject({ ok: true });
  await machine.daemon.stop();
  const input = { homeId: fixture.serverId, managedId, when: 'now', expectedRevision: managed.intentRevision,
    intent: 'delete', reviewedDependencies: true };
  const offlineDelete = await member.execute('machines.managed.delete', input,
    { presentUserConfirmation: { actionId: 'machines.managed.delete' } });
  expect(offlineDelete, JSON.stringify(offlineDelete)).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
  await machine.restart();
  const deleted = await member.execute('machines.managed.delete', input,
    { presentUserConfirmation: { actionId: 'machines.managed.delete' } });
  expect(deleted, JSON.stringify(deleted)).toMatchObject({ ok: true });
  if (!deleted.ok) throw new Error(deleted.errorCode);
  const deleteOutput = ManagedDeleteOutputV1Schema.parse(deleted.result);
  if (deleteOutput.kind !== 'accepted') throw new Error(`Member Delete did not start: ${JSON.stringify(deleteOutput)}`);
  expect(deleteOutput.managedId).toBe(managedId);
  const deletion = await waitForOperation(deleteOutput.operation);
  expect((await read())?.allocation, JSON.stringify(deletion)).toBe('confirmed-absent');
  expect(execFileSync('docker', ['ps', '--all', '--filter', `label=happier.managed-machine=${managedId}`,
    '--format', '{{.ID}}'], { encoding: 'utf8' }).trim()).toBe('');
  ownedContainerIds.delete(containerId);
  ownedManagedIds.delete(managedId);
  expect(await owner.execute('teams.archive', { v: 1, teamId: team.id },
    { presentUserConfirmation: { actionId: 'teams.archive' } })).toMatchObject({ ok: true });
  expect(await owner.execute('teams.get', { v: 1, teamId: team.id }))
    .toMatchObject({ ok: true, result: { archivedAt: expect.any(Number) } });

  async function verifyPersonalProvider() {
    if (allocation?.operation.state !== 'succeeded') {
      throw new Error(`The member's guest bootstrap did not succeed: ${JSON.stringify(allocation?.operation.error)}`);
    }
    let machineId = '';
    await waitForApi(async () => {
      machineId = (await read())?.enrolledMachineId ?? '';
      return Boolean(machineId && ui.isMachineControlReady(machineId));
    }, { context: 'Member’s installed guest is enrolled and online' });
    const execute = (id: ActionId, input: unknown) => ui.executeConfirmed(id, input, memberUiContext());
    const result = async (id: ActionId, pending: ReturnType<typeof execute>) => {
      const response = await pending;
      if (!response.ok) throw new Error(`${id} refused: ${JSON.stringify(response)}`);
      return response.result;
    };

    const key = randomUUID();
    const modelId = 'oa22-container-model';
    const answer = `Container model answer ${randomUUID()}`;
    // The Origin listens only in the enrolled guest's network namespace. The
    // model list and completion both require the member's saved Provider key.
    const portFile = '/tmp/happier-oa22-provider-port';
    const modelsRequestedFile = '/tmp/happier-oa22-provider-models-requested';
    const program = String.raw`import json, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
key, model, answer, port_file, models_requested_file = sys.argv[1:]
class Provider(BaseHTTPRequestHandler):
    def authorized(self):
        if self.headers.get("Authorization") == "Bearer " + key:
            return True
        self.send_error(401)
        return False

    def do_GET(self):
        if self.path != "/v1/models":
            self.send_error(404)
            return
        with open(models_requested_file, "w"):
            pass
        if not self.authorized():
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"object": "list", "data": [{"id": model, "object": "model"}]}).encode())

    def do_POST(self):
        if self.path != "/v1/chat/completions":
            self.send_error(404)
            return
        if not self.authorized():
            return
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if request.get("model") != model:
            self.send_error(400)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        user = next((str(message["content"]) for message in reversed(request["messages"]) if message["role"] == "user"), "")
        text = answer + (" after resume" if "after resume" in user else " on next send" if "next send" in user else "")
        for delta, reason in [({"role": "assistant", "content": text}, None), ({}, "stop")]:
            chunk = {"id": "oa22-answer", "model": model, "created": 1, "object": "chat.completion.chunk",
                     "choices": [{"index": 0, "delta": delta, "finish_reason": reason}]}
            self.wfile.write(("data: " + json.dumps(chunk) + "\n\n").encode())
        self.wfile.write(b"data: [DONE]\n\n")

server = HTTPServer(("127.0.0.1", 0), Provider)
with open(port_file, "w") as port:
    port.write(str(server.server_port))
server.serve_forever()
`;
    const startedProvider = spawnSync('docker',
      ['exec', '--detach', containerId, 'python3', '-c', program, key, modelId, answer, portFile, modelsRequestedFile], { encoding: 'utf8' });
    if (startedProvider.status !== 0) throw new Error(`Guest model server failed to start: ${startedProvider.stderr}`);
    let port = '';
    await waitFor(() => {
      const ready = spawnSync('docker', ['exec', containerId, 'cat', portFile], { encoding: 'utf8' });
      port = ready.status === 0 ? ready.stdout.trim() : '';
      return /^\d+$/.test(port);
    }, { context: 'Loopback model server in the enrolled container' });

    const { secretRef } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(
      await result('secrets.create', execute('secrets.create', { name: 'Container Provider key', kind: 'apiKey', value: key })));
    const connectionId = ProviderConnectionIdSchema.parse('pc_member_container');
    expect(await result('providers.connections.create_custom', execute('providers.connections.create_custom', {
      action: 'createCustom', connectionId, savedSecretId: secretRef, enable: false, manualModels: [{ id: modelId }],
      template: normalizeCustomProviderTemplateV1({ name: 'Member container Provider', protocol: 'openai-chat',
        baseUrl: `http://127.0.0.1:${port}/v1`, credentialStyle: 'bearer', catalog: 'probe' }),
    }))).toMatchObject({ status: 'success' });

    expect(await result('providers.connections.enabled.set', execute('providers.connections.enabled.set', {
      action: 'setEnabled', scope: 'machine', enabled: true, connectionId, machineId,
    }))).toMatchObject({ status: 'success' });
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.pi', localId: 'pi' } } as const;
    const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
    const projectionInput = { machineId, agentTargetKey, sourceConnectionId: connectionId };
    const projection = DaemonProviderModelProjectionResponseV1Schema.parse(
      await result('providers.models.projection', execute('providers.models.projection', projectionInput)));
    if (projection.status !== 'success') throw new Error(`Guest model picker refused: ${JSON.stringify(projection.error)}`);
    const chosen = projection.groups.flatMap(group => group.rows).find(row =>
      row.ref.modelId === modelId && 'providerConnectionId' in row.ref && row.ref.providerConnectionId === connectionId);
    expect(chosen?.sources).toMatchObject({ manual: true, probe: false });
    expect(spawnSync('docker', ['exec', containerId, 'test', '!', '-e', modelsRequestedFile]).status).toBe(0);
    if (!chosen) throw new Error('The model picker did not return the loopback model');

    const installed = DaemonAgentInstallStartResponseSchema.parse(await result('machines.agents.install',
      execute('machines.agents.install', { machineId, agentId: 'pi', intent: 'install',
        consent: { vendorRecipe: true } })));
    if (!installed.ok) throw new Error(`Guest Pi install refused: ${installed.errorCode}`);
    // Use the App's install observer to get the outcome of this exact job.
    const { waitForAgentInstallJob } = await import('../../../../apps/ui/sources/agents/machineAgents/installJobs/installJobStore');
    const outcome = await waitForAgentInstallJob({ serverId: ui.serverId, accountId: memberId, machineId, agentId: 'pi' }, installed.jobId);
    expect(outcome).toMatchObject({ kind: 'succeeded' });

    const start = await joinSessionStart({ executeAsPerson: execute }, ui.serverId, await execute('session.spawn_new', {
      executionTarget: { serverId: ui.serverId, machineId }, directory: { kind: 'path', path: '/workspace' },
      agentTarget, terminal: { mode: 'plain' }, initialInput: { text: 'Reply with a short greeting.' },
      modelSelection: createPersonalSessionModelSelection(chosen.ref, Date.now()),
    }));
    const session = SessionSpawnNewActionResultV1Schema.parse(await result('session.spawn_new', Promise.resolve(start)));
    if (session.type !== 'success') throw new Error(`Guest Pi Session did not start: ${JSON.stringify(session)}`);
    const waitForAnswer = (expected: string) => waitForApi(async () => {
      const transcript = SessionTranscriptGetSemanticSuccessSchema.parse(await result('session.transcript.get',
        execute('session.transcript.get', { sessionId: session.sessionId, roles: ['assistant'] })));
      return transcript.items.some(item => item.text?.includes(expected));
    }, { context: 'Pi transcript contains the answer from the loopback model' });
    await waitForAnswer(answer);
    const send = async (message: string) => {
      expect(await result('session.message.send', execute('session.message.send', {
        sessionId: session.sessionId, message, reply: 'none',
      }))).toMatchObject({ status: 'accepted' });
    };
    await send('Answer on the next send.');
    await waitForAnswer(`${answer} on next send`);
    await result('session.stop', execute('session.stop', { sessionId: session.sessionId }));
    await send('Answer after resume.');
    await waitForAnswer(`${answer} after resume`);
    await result('session.stop', execute('session.stop', { sessionId: session.sessionId }));

    // The other Person clients restore their own Accounts on the App harness.
    await closeMemberApp?.();
    closeMemberApp = undefined;
    for (const other of [owner, outsider]) {
      const projected = await other.executeAsPerson('providers.models.projection', projectionInput);
      if (!projected.ok) continue;
      const visible = DaemonProviderModelProjectionResponseV1Schema.parse(projected.result);
      if (visible.status === 'success') {
        expect(visible.groups.flatMap(group => group.rows).some(row =>
          'providerConnectionId' in row.ref && row.ref.providerConnectionId === connectionId)).toBe(false);
      }
    }
    const ownerProbe = await owner.executeAsPerson('providers.probe', { connectionId, machineId });
    expect(ownerProbe.ok && (ownerProbe.result as { status?: unknown }).status === 'success').toBe(false);
  }
};

it('TH.J5 creates and archives a Team and lets its member delete their own container with typed lifecycle refusals', runContainerJourney(false));
it('TH.J5 uses a personal Provider in the member’s own Restricted container', runContainerJourney(true));
