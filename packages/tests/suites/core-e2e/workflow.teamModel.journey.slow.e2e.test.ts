import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connectUiPersonActionClient, mountUiWorkflowEnginePicker, pressUiWorkflowStart, readUiBundledClaudeDeclaration } from '@happier-tests/ui-action-client';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { QualifiedConnectedAccountCredentialMutationV4Schema, QualifiedConnectedAccountCredentialMutationSuccessV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountCredentialMutationV4';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { TeamCredentialSourceCandidateListOutputV1Schema } from '@happier-dev/protocol/teams/credentials/sourceCandidatesV1';
import { TeamCredentialResourceDiscoveryPageV1Schema, TeamCredentialResourceSummaryV1Schema,
  teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { WorkflowDefinitionCreateResultV1Schema, WorkflowInvocationListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { decrypt } from '../../../../apps/cli/src/api/encryption';
import { readOwnAccountXWingPublicKey } from '../../../../apps/cli/src/api/encryption/resourceDataKey';
import { prepareCliPrivateLabel } from '../../../../apps/cli/src/api/privateLabels';
import { readCurrentContributionRegistry } from '../../../../apps/cli/src/agent/catalog/snapshot';
import { projectAgentProviderBrokerApplications, resolveManagedProviderBrokerPurpose } from '../../../../apps/cli/src/providers/broker/applicationProjection';
import { MUSE_MSP_PLAYBACK_SCRIPT, readMuseLoginRecording } from '../../../plugins/muse/src/agent/testkit/mspProcess';
import { readEncryptedAccountWritePolicy } from '../../src/testkit/accountSettings';
import { startFinJourneyFixture, type FinJourneyFixture } from '../../src/testkit/finJourney';
import { fakeClaudeFixturePath, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { fetchAccountId } from '../../src/testkit/socialFriends';
import { decodeBase64 } from '../../src/testkit/messageCrypto';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { fetchMessagesSince } from '../../src/testkit/sessions';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });
const service = { pluginId: 'happier.agent.muse', localId: 'muse-account' };
const modelId = 'muse-spark-1.3-contributor';
type Account = Awaited<ReturnType<FinJourneyFixture['createAccount']>>;

// Only native provider processes are doubled. Credential import, sharing,
// application pairing, model projection, encrypted Save and recipient launch
// use their public HTTP/Action owners and the real server, DB and two daemons.
describe('FIN Account B shared model through the real authoring picker and native Session', () => {
  let fixture: FinJourneyFixture | undefined;
  let owner: Account;
  let member: Account;
  let hub: Awaited<ReturnType<FinJourneyFixture['enrollDaemon']>>;
  let worker: Awaited<ReturnType<FinJourneyFixture['enrollDaemon']>>;
  let ui: Awaited<ReturnType<typeof connectUiPersonActionClient>> | undefined;
  let picker: Awaited<ReturnType<typeof mountUiWorkflowEnginePicker>> | undefined;
  let auditPath: string;
  let nativeEnv: NodeJS.ProcessEnv;
  beforeEach(async () => {
  const testDir = run.testDir(`fin-team-model-${randomUUID()}`);
  const bin = join(testDir, 'bin');
  const nativeHome = join(testDir, 'native-home');
  auditPath = join(testDir, 'native-launches.jsonl');
  await Promise.all([bin, nativeHome].map(path => mkdir(path, { recursive: true })));
  const recording = await readMuseLoginRecording();
  const musePath = join(bin, 'muse');
  await writeFile(musePath, `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('muse 1.4.15'); process.exit(0); }
const capture = ${JSON.stringify(recording)};
for (const row of capture.rows) { const models = row.message?.result?.models;
  if (Array.isArray(models) && process.env.META_API_KEY === 'fin-synthetic-muse-key') {
    for (const id of ['muse-spark-1.2-contributor', 'muse-spark-1.3-contributor']) {
      const base = models.find(model => model.modelId === id.replace('-contributor', ''));
      models.push({ ...base, modelId: id, displayLabel: id, isDefault: false });
    }
  }
}
process.env.MUSE_TEST_RECORDING = JSON.stringify(capture);
process.env.MUSE_TEST_SCHEMA = '{}';
${MUSE_MSP_PLAYBACK_SCRIPT}
`, { mode: 0o755 });
  const claudePath = join(bin, 'claude.mjs');
  await writeFile(claudePath, `import { appendFileSync } from 'node:fs';
if (process.argv.includes('--output-format')) appendFileSync(${JSON.stringify(auditPath)}, JSON.stringify({
  model: process.argv[process.argv.indexOf('--model') + 1],
  brokerEndpoint: /^http:\\/\\/127\\.0\\.0\\.1:/.test(process.env.ANTHROPIC_BASE_URL || ''),
  ownerCredentialPresent: Object.values(process.env).some(value => value === 'fin-synthetic-muse-key'),
}) + '\\n');
await import(${JSON.stringify(pathToFileURL(fakeClaudeFixturePath()).href)});
`);
  const features = { ...process.env, HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
    HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1' };
  nativeEnv = { ...features, HOME: nativeHome, USERPROFILE: nativeHome, XDG_CONFIG_HOME: join(nativeHome, 'config'),
    XDG_DATA_HOME: join(nativeHome, 'data'), HAPPIER_MUSE_PATH: musePath, MUSE_INSTALL_DIR: bin,
    PATH: [bin, process.env.PATH].filter(Boolean).join(delimiter), HAPPIER_CLAUDE_PATH: claudePath,
    META_API_KEY: '', OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' };
    fixture = await startFinJourneyFixture({ testDir, serverEnv: features });
    owner = await fixture.createAccount('team-owner');
    member = await fixture.createAccount('team-member');
    await fixture.claimHomeOwner(owner);
  });
  beforeEach(async () => {
    if (!fixture) throw new Error('Team Home did not start');
    // The owner's computer opens the shared credential, so it needs the Account's confirmed key too.
    hub = await fixture.enrollDaemon(owner, { env: nativeEnv, recoverMachineContentRoot: true });
  });
  beforeEach(async () => {
    if (!fixture) throw new Error('Team Home did not start');
    // Only a paired computer has a confirmed key, and the Home starts an encrypted Session on no other.
    worker = await fixture.enrollDaemon(member, { env: nativeEnv, recoverMachineContentRoot: true });
  });
  afterEach(async () => {
    try { await picker?.close(); }
    finally {
      picker = undefined;
      try { await ui?.close(); }
      finally { ui = undefined; await fixture?.stop(); fixture = undefined; }
    }
  });
  it('J8 Account B starts the reopened Team model Workflow and continues its child conversation after approval', async () => {
    const home = fixture;
    if (!home) throw new Error('Team model journey fixture did not start');
    async function act(account: Account, actionId: ActionId, input: unknown) {
      const result = await account.execute(actionId, input, { presentUserConfirmation: { actionId },
        externalActionTarget: { kind: 'machine', machineId: worker.target.machineId,
          project: { machineId: worker.target.machineId, directory: worker.workspaceDir } } });
      if (!result.ok) throw new Error(`${actionId}: ${result.errorCode} ${result.error ?? ""} ${JSON.stringify(result.failureCause ?? null)}`);
      return result.result;
    }
    const ref = { service, accountId: randomUUID() };
    const metadata = { displayName: 'FIN synthetic Muse', providerIdentity: { accountId: ref.accountId } };
    const payload = projectQualifiedConnectedAccountCredentialPlaintextV1({ ref, authenticationModeId: 'api-key',
      payload: { v: 1, values: { credentialMode: 'manual', inferenceKey: 'fin-synthetic-muse-key' } }, metadata, now: Date.now() });
    const writePolicy = await readEncryptedAccountWritePolicy({ baseUrl: home.server.baseUrl, token: owner.credentials.token });
    const imported = await fetchJson<unknown>(`${home.server.baseUrl}/v4/connect/qualified/credential`, {
      method: 'POST', headers: { Authorization: `Bearer ${owner.credentials.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(QualifiedConnectedAccountCredentialMutationV4Schema.parse({ ref, authenticationModeId: 'api-key',
        content: sealQualifiedConnectedAccountContentEnvelope({ writePolicy, kind: 'credential', accountMode: 'e2ee',
          material: owner.credentials.encryption, payload, randomBytes }),
        metadata, expectedCredentialRevision: null })),
    });
    expect(imported.status).toBe(200);
    QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(imported.data);
    const ownerId = await fetchAccountId(home.server.baseUrl, owner.credentials.token);
    const memberId = await fetchAccountId(home.server.baseUrl, member.credentials.token);
    const teamId = TeamCreationResultV1Schema.parse(await act(owner, 'teams.create', { v: 1, name: 'FIN model sharing',
      initialOwnerAccountId: ownerId, requestKey: randomUUID() })).id;
    await act(owner, 'teams.members.add', { v: 1, teamId, accountId: memberId, role: 'member', historyAccess: 'all_existing' });
    const source = TeamCredentialSourceCandidateListOutputV1Schema.parse(await act(owner, 'teams.credentials.sources.list', { teamId }))
      .candidates.find(candidate => candidate.source.kind === 'connected_account' && candidate.source.target.account.accountId === ref.accountId);
    if (!source) throw new Error('Public source discovery omitted the imported credential');
    const resourceId = randomUUID();
    const displayName = await prepareCliPrivateLabel({
      endpoint: home.actionServerApiUrl, token: owner.credentials.token, accountId: ownerId,
      accountMode: 'e2ee', homeId: home.serverId,
      readXWingPublicKey: () => readOwnAccountXWingPublicKey(owner.credentials),
      recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, owner: { kind: 'team', teamId },
      binding: teamCredentialDisplayNamePrivateLabelBindingV1(resourceId), value: 'FIN Team Muse',
    });
    const resource = TeamCredentialResourceSummaryV1Schema.parse(await act(owner, 'teams.credentials.create', {
      teamId, resourceId, displayName, source: source.source, deliveryPolicy: { preferredAllowedModes: ['brokered'] },
      sessionUsePolicy: 'personal_allowed', brokerPlacement: { kind: 'machine', machineId: hub.target.machineId },
      requestPolicy: null, allMembersAllowedRoutes: ['brokered'], groupGrants: [], memberGrants: [], usageLimits: [],
    }));
    const target = 'agent:happier.agent.claude/claude';
    const declaration = await readUiBundledClaudeDeclaration();
    const registry = readCurrentContributionRegistry();
    const application = projectAgentProviderBrokerApplications({ registry, agentTargetKey: target,
      acceptedProtocols: declaration.acceptsProtocols }).find(candidate =>
      resolveManagedProviderBrokerPurpose({ registry, application: candidate, service })?.purpose === 'meta-upstream');
    if (!application) throw new Error('Claude has no declared Muse Provider application');
    const entitled = TeamCredentialResourceDiscoveryPageV1Schema.parse(await act(member, 'teams.credentials.entitled.list', {
      teamIds: [teamId], application, executionMachineId: worker.target.machineId }));
    expect(entitled.failures).toEqual([]);
    const projection = DaemonProviderModelProjectionResponseV1Schema.parse(await act(member, 'providers.models.projection', {
      machineId: worker.target.machineId, agentTargetKey: target, mode: 'picker', teamCredentialResources: entitled.resources }));
    expect(projection.status).toBe('success');
    if (projection.status !== 'success') throw new Error(`Model projection failed: ${projection.error.code}`);
    const selected = projection.teamCredentialResources?.find(row => row.id === resourceId)?.providerModels
      .find(row => row.selection.modelId === modelId && row.application.agentTargetKey === target);
    expect(selected, 'Account B must receive the exact supported cross-service Provider/model pairing').toBeDefined();
    if (!selected) throw new Error('Shared Muse contributor model absent');
    ui = await connectUiPersonActionClient({ serverUrl: home.actionServerApiUrl, accountSecret: member.auth.accountSigningSeed });
    picker = await mountUiWorkflowEnginePicker({ serverId: ui.serverId, machineId: worker.target.machineId,
      directory: worker.workspaceDir, values: { agentTarget: { kind: 'agent', identity: declaration.identity },
        permissionMode: 'read-only', conversation: { kind: 'fresh' } } });
    expect(await picker.waitForModelRow(selected.selection)).toMatchObject({ disabled: false });
    const authored = await picker.chooseModel(selected.selection);
    const binding = authored.teamCredentialBindings?.find(candidate => candidate.slot.kind === 'provider_model');
    expect(binding).toMatchObject({ teamId, resourceId, expectedResourceRevision: resource.revision,
      deliveryMode: 'brokered', providerModelSelection: { agentTargetKey: target, modelId, application,
        executionMachineId: worker.target.machineId } });
    const document = (text: string) => ({ text, references: [], attachments: [] });
    const saved = WorkflowDefinitionCreateResultV1Schema.parse(await act(member, 'workflow.definition.create', {
      definitionId: randomUUID(), metadata: { title: 'Account B shared model' }, definition: { version: 1,
        defaults: authored,
        blocks: [
          { kind: 'step', id: 'shared-model', document: document('Reply with the shared model.'), input: [], result: { kind: 'text' } },
          { kind: 'wait', id: 'approve', document: document('Approve a second turn on the same shared model.') },
          { kind: 'step', id: 'continue-model', document: document('Continue in the approved conversation.'), input: [],
            execution: { conversation: { kind: 'from_step', producer: { blockId: 'shared-model', scope: { kind: 'current' } } } },
            result: { kind: 'text' } },
        ] },
    }));
    const reopened = WorkflowDefinitionCreateResultV1Schema.parse(await act(member, 'workflow.definition.get', { definitionId: saved.definitionId }));
    expect(reopened.definition.defaults?.teamCredentialBindings).toEqual(authored.teamCredentialBindings);
    await picker.reopen(reopened.definition.defaults ?? {});
    expect(await picker.waitForModelRow(selected.selection, { selected: true }))
      .toMatchObject({ disabled: false, selected: true });
    expect(await owner.execute('workflow.definition.get', { definitionId: saved.definitionId }))
      .toMatchObject({ ok: false });
    const { kind: _selectionKind, ...teamModelRef } = selected.selection;
    const started = SessionSpawnNewActionResultV1Schema.parse(await act(member, 'session.spawn_new', {
      executionTarget: worker.target, directory: { kind: 'path', path: worker.workspaceDir },
      agentTarget: { kind: 'agent', identity: declaration.identity },
      modelSelection: { v: 2, updatedAt: Date.now(), ref: { source: 'team_resource', ...teamModelRef } },
      connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
    }));
    expect(started).toMatchObject({ type: 'success' });
    if (started.type !== 'success') throw new Error('Shared model native Session did not open');
    await act(member, 'session.message.send', { sessionId: started.sessionId, message: 'Verify the shared model launch.' });
    await waitFor(async () => (await readFile(auditPath, 'utf8').catch(() => '')).split('\n').filter(Boolean)
      .map(line => JSON.parse(line) as { model: string }).some(row => row.model === modelId), { context: 'Account B native model launch' });
    const evidence = (await readFile(auditPath, 'utf8')).split('\n').filter(Boolean)
      .map(line => JSON.parse(line) as { model: string; brokerEndpoint: boolean; ownerCredentialPresent: boolean });
    expect(evidence).toContainEqual({ model: modelId, brokerEndpoint: true, ownerCredentialPresent: false });
    // A launch audit alone cannot distinguish a usable native Session from a
    // child that exits before replying. Observe the persisted assistant turn.
    const sessionCrypto = await readDecryptedSessionMetadataV2({ baseUrl: home.server.baseUrl,
      token: member.credentials.token, sessionId: started.sessionId, credentials: member.credentials });
    const sessionSecret = sessionCrypto.selectedSecret;
    if (!sessionSecret) throw new Error('Expected the fixture Session content key');
    await waitFor(async () => {
      const replies = (await fetchMessagesSince({ baseUrl: home.server.baseUrl, token: member.credentials.token,
        sessionId: started.sessionId, afterSeq: 0 })).map(row => decrypt(sessionSecret,
          sessionCrypto.selectedUsesDataKeyVariant ? 'dataKey' : 'legacy', decodeBase64(row.content.c)) as unknown);
      expect(replies).toEqual(expect.arrayContaining([expect.objectContaining({ role: 'agent',
        content: expect.objectContaining({ type: 'acp', agentId: 'claude', data: expect.objectContaining({
          type: 'message', message: 'FAKE_CLAUDE_OK_1',
        }) }),
      })]));
      return true;
    }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'Account B persists a native assistant reply' });
    // Press Start on what the recipient reopened; do not make a second model
    // selection for the detached Run or supply its accepted child selection.
    const homeServerId = home.serverId;
    async function workflowAct(actionId: ActionId, input: unknown) {
      if (!ui) throw new Error('Team model UI Action client is not mounted');
      const result = await ui.executeConfirmed(actionId, input, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, serverId: ui.serverId, serverIdentityId: homeServerId,
        actionRequestId: randomUUID(), externalActionTarget: { kind: 'machine', machineId: worker.target.machineId,
          project: { machineId: worker.target.machineId, directory: worker.workspaceDir } } });
      if (!result.ok) throw new Error(`${actionId}: ${result.errorCode} ${result.error ?? ""} ${JSON.stringify(result.failureCause ?? null)}`);
      return result.result;
    }
    const pressed = await pressUiWorkflowStart({ definitionId: reopened.definitionId, definition: reopened.definition,
      runId: randomUUID(), executionTarget: { kind: 'detached_run' },
      project: { machineId: worker.target.machineId, directory: worker.workspaceDir }, confirmed: true, refusal: 'inline' });
    expect(pressed.run, JSON.stringify(pressed.refusal)).not.toBeNull();
    if (!pressed.run) throw new Error('The saved Workflow did not start');
    const runId = pressed.run.run.id;
    const invocations = async () => WorkflowInvocationListResultV1Schema.parse(await workflowAct(
      'workflow.run.invocations.list', { runId, includeContent: true })).invocationDetails ?? [];
    expect(await workflowAct('workflow.run.wait', { runId, conditions: ['attention', 'terminal'] }))
      .toMatchObject({ observation: 'needs_attention' });
    const held = await invocations();
    const first = held.find(row => row.progress.invocationPath.blockId === 'shared-model');
    const gate = held.find(row => row.progress.invocationPath.blockId === 'approve');
    const child = first?.progress.execution;
    expect(first).toMatchObject({ index: { lifecycle: 'completed' }, progress: { result: expect.stringMatching(/^FAKE_CLAUDE_OK_/u) } });
    expect(gate).toMatchObject({ index: { lifecycle: 'waiting_for_review' } });
    expect(held.some(row => row.progress.invocationPath.blockId === 'continue-model')).toBe(false);
    if (!gate || child?.kind !== 'detached_run') throw new Error('The held Run did not publish its child and approval');
    const workflowEvidence = (await readFile(auditPath, 'utf8')).split('\n').filter(Boolean)
      .map(line => JSON.parse(line) as { model: string; brokerEndpoint: boolean; ownerCredentialPresent: boolean });
    expect(workflowEvidence.length).toBeGreaterThan(evidence.length);
    expect(workflowEvidence.slice(evidence.length)).toContainEqual({ model: modelId, brokerEndpoint: true, ownerCredentialPresent: false });

    await workflowAct('workflow.run.invocations.complete_review', { runId, invocation: { recordId: gate.index.id },
      expectedContentRevision: gate.index.contentRevision, mode: 'use_result' });
    const finished = await workflowAct('workflow.run.wait', { runId, conditions: ['terminal', 'attention'] });
    const continued = (await invocations()).find(row => row.progress.invocationPath.blockId === 'continue-model');
    expect(finished, JSON.stringify(continued)).toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
    expect(continued).toMatchObject({ index: { lifecycle: 'completed' }, progress: {
      execution: { kind: 'detached_run', runId: child.runId }, result: expect.stringMatching(/^FAKE_CLAUDE_OK_/u),
    } });
    if (continued?.progress.execution?.kind !== 'detached_run') throw new Error('The continued child did not publish its input');
    expect(continued.progress.execution.localInputId).not.toBe(child.localInputId);
  });
});
