import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { prepareActionCompletionV1 } from '@happier-dev/protocol/actions/actionCompletion';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { ArtifactReadBatchInputV1Schema, ArtifactReadHeadersBatchInputV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ArtifactRevisionV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import { readSessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { PROFILE_RECORD_READ_ROUTE_V1, PROFILE_ROWS_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { SessionInitialTriggerV1Schema, WorkflowTriggerListResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { selectOwnAgentKey, SYNTHETIC_CREDENTIAL_MARKER } from '../../src/testkit/ownAgentKey';
import { resolveTestDbProvider } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });
const turnWaitMs = 60_000;
type Account = Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
type Machine = Awaited<ReturnType<TeamSetupFFixture['enrollDaemon']>>;

function succeeded(result: ActionExecuteResult, actionId: string): unknown {
  if (!result.ok) throw new Error(`${actionId} refused: ${result.errorCode}`);
  return result.result;
}

function readCrewId(result: unknown): string {
  if (typeof result === 'object' && result !== null && 'crewId' in result && typeof result.crewId === 'string') {
    return result.crewId;
  }
  throw new Error('Crew creation did not return a Crew identity');
}

function readSessionId(result: unknown): string {
  const created = SessionSpawnNewActionResultV1Schema.parse(result);
  if (created.type === 'error') throw new Error(`Session birth refused: ${created.code}`);
  if (created.type === 'pending') throw new Error('Session birth returned no terminal result');
  return created.sessionId;
}

const lead = { rowId: 'lead', as: 'session', roleId: 'orchestrator', label: 'Release lead', job: 'Coordinate the release' };
const claude = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
const codex = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
const builder = { rowId: 'builder', as: 'session', label: 'Builder',
  job: 'Prepare the release', instructions: 'Verify the release notes before changing them.',
  setup: { kind: 'custom', setup: { preferredAgentTargetKey: buildBackendTargetKeyV2(claude) } } };
const check = { rowId: 'check', as: 'subagent', label: 'Release check',
  job: 'Check the release evidence', instructions: 'Report the verification result.' };

describe('Crew delegation through a signed Home and native Session Actions', { tags: ['decisive'] }, () => {
  let fixture: TeamSetupFFixture;
  let owner: Account;
  let requester: Account;
  let outsider: Account;
  let machine: Machine;
  let nativeLog: string;
  let codexLog: string;
  let restoreFirstUseAnswer: (() => void) | undefined;
  const batchedArtifactReads: string[] = [];

  beforeAll(async () => {
    restoreFirstUseAnswer = installPersonFirstUseAnswerBoundary();
    const testDir = run.testDir('work-loop-crew-delegate-and-report');
    const dbProvider = resolveTestDbProvider(process.env, { fallbackProvider: 'sqlite' }) === 'postgres' ? 'postgres' : 'sqlite';
    const isArtifactBatchRead = ({ method, path }: { method: string; path: string }) =>
      method === 'POST' && path === '/v1/artifacts/read';
    fixture = await startTeamSetupFFixture({ testDir, dbProvider, personActionSurface: 'coreAction',
      observeActionRequests: true, advertiseRequestObservationEndpoint: true,
      captureRequestBody: isArtifactBatchRead,
      beforeForwardResponse: request => {
        if (!isArtifactBatchRead(request)) return;
        if (!request.body?.complete || request.body.truncated) throw new Error('Incomplete Artifact read request observation');
        const batch: unknown = JSON.parse(request.body.text);
        if (ArtifactReadHeadersBatchInputV1Schema.safeParse(batch).success) return;
        const read = ArtifactReadBatchInputV1Schema.safeParse(batch);
        if (!read.success) throw new Error('Invalid Artifact read request observation');
        batchedArtifactReads.push(...read.data.artifactIds);
      },
    });
    const native = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'native'),
      captureEnvironmentKeys: ['RELEASE_REGION', 'RELEASE_TOKEN'], logFullStdin: true, captureStartupInstructions: true, scenario: 'delegate-evidence-json' });
    nativeLog = native.logPath;
    codexLog = join(testDir, 'codex-native-requests.jsonl');
    const codexExecutable = await writeFakeCodexAppServerScript({ dir: testDir, requestLogPath: codexLog,
      assistantReply: 'The release evidence is ready for review.' });
    [owner, requester, outsider] = await Promise.all([
      fixture.createAccount('crew-machine-custodian'), fixture.createAccount('crew-lead-requester'),
      fixture.createAccount('crew-outsider'),
    ]);
    expect((await fixture.claimHomeOwner(owner)).result.status).toBe('claimed');
    machine = await fixture.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: native.executablePath,
      HAPPIER_CODEX_PATH: codexExecutable, HAPPIER_CODEX_APP_SERVER_BIN: codexExecutable,
      HAPPIER_CODEX_BACKEND_MODE: 'appServer' } });
  }, 0);

  afterAll(async () => {
    restoreFirstUseAnswer?.();
    await fixture?.stop();
  });

  async function createCrew(crew: unknown, author = owner) {
    // The approved wire ID reaches the real registry even while U3 is absent.
    const result = await author.executeReviewed('crews.create' as ActionId, { crew });
    return readCrewId(succeeded(result, 'crews.create'));
  }

  async function spawn(
    crewId: string,
    keepRunningAsBot = false,
    author = owner,
    ownKey: Awaited<ReturnType<typeof selectOwnAgentKey>> | Record<string, never> = {},
  ) {
    const started = await author.executeAsPerson('session.spawn_new', { ...ownKey, crewId, keepRunningAsBot,
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' } });
    const joined = await joinSessionStart(author, machine.target.serverId, started);
    return readSessionId(succeeded(joined, 'session.spawn_new'));
  }

  async function nativeAction(sessionId: string, actionId: ActionId, input: unknown, author = owner) {
    const previous = await fetchSessionV2(fixture.server.baseUrl, author.auth.token, sessionId);
    const result = await fixture.executeSessionMcpAction(author, { sessionId, logPath: nativeLog }, actionId, input);
    await waitFor(async () => {
      const current = await fetchSessionV2(fixture.server.baseUrl, author.auth.token, sessionId);
      return current.latestTurnId !== previous.latestTurnId && current.latestTurnStatus === 'completed';
    }, { context: `${actionId} native caller turn completes`, timeoutMs: turnWaitMs });
    return result;
  }

  it('proves the Crew fixture can deliver a native turn through its Home and daemon', async () => {
    await fixture.assertKnownGoodMachineControl(owner, machine);
    const start = { executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
      terminal: { mode: 'plain' },
    };
    const sessionId = readSessionId(succeeded(await owner.executeAsPerson('session.spawn_new', start), 'session.spawn_new'));
    expect(await fetchSessionV2(fixture.server.baseUrl, owner.auth.token, sessionId)).toMatchObject({ id: sessionId });
    const prompt = 'Crew fixture control: finish the ordinary Session turn.';
    expect(await owner.executeAsPerson('session.message.send', { sessionId, message: prompt, reply: 'none' }))
      .toMatchObject({ ok: true, result: { status: 'accepted' } });
    await waitForFakeClaudeUserText(nativeLog, text => text.includes(prompt), { timeoutMs: turnWaitMs });
    await waitFor(async () => (await fetchSessionV2(fixture.server.baseUrl, owner.auth.token, sessionId))
      .latestTurnStatus === 'completed', { context: 'ordinary native turn settles', timeoutMs: turnWaitMs });
  });

  async function roster(sessionId: string, author = owner): Promise<string> {
    const { work } = await author.readSessionMetadata(sessionId);
    return JSON.stringify(isRecord(work) ? work.sessionRolesV1 ?? null : null);
  }

  function artifactReads(crewIds: string[]): string[] {
    const direct = fixture.takeRequestObservations().flatMap(({ method, path }) => method === 'GET'
      ? crewIds.filter(id => `/v1/artifacts/${id}` === path.split('?')[0])
      : []);
    return [...direct, ...batchedArtifactReads.splice(0).filter(id => crewIds.includes(id))];
  }

  function presetReads(requests: ReturnType<TeamSetupFFixture['takeRequestObservations']>) {
    return requests.filter(({ method, path }) => {
      const requestPath = path.split('?')[0];
      return (method === 'GET' && requestPath === PROFILE_ROWS_ROUTE_V1)
        || (method === 'POST' && requestPath === PROFILE_RECORD_READ_ROUTE_V1);
    });
  }

  function presetRecordReads(requests: ReturnType<TeamSetupFFixture['takeRequestObservations']>) {
    return presetReads(requests).filter(({ method }) => method === 'POST');
  }

  async function shareMachineWithRequester() {
    const ownerId = readAccountIdFromToken(owner.credentials.token);
    const requesterId = readAccountIdFromToken(requester.credentials.token);
    if (!ownerId || !requesterId) throw new Error('Expected both signed Crew Account identities');
    const readGrant = () => requester.execute('machines.access.grants.list', machine.target);
    const existing = await readGrant();
    if (existing.ok && MachineAccessGrantsListResponseV1Schema.safeParse(existing.result).data?.access.accessState === 'ready') return;
    const team = await owner.executeAsPerson('teams.create', {
      v: 1, name: 'Release collaborators', initialOwnerAccountId: ownerId, requestKey: randomUUID(),
    });
    const { id: teamId } = TeamSummaryV1Schema.parse(succeeded(team, 'teams.create'));
    expect(await owner.executeAsPerson('teams.members.add', { v: 1, teamId,
      accountId: requesterId, role: 'member', historyAccess: 'all_existing' })).toMatchObject({ ok: true });
    const grant = await owner.executeAsPerson('machines.access.grant.set', {
      ...machine.target, principal: { kind: 'account', accountId: requesterId }, level: 'view',
    });
    expect(grant, JSON.stringify(grant)).toMatchObject({ ok: true, result: { kind: 'saved' } });
    const access = await readGrant();
    if (access.ok && MachineAccessGrantsListResponseV1Schema.parse(access.result).access?.accessState === 'key_pending') {
      await owner.executeAsPerson('machines.access.prepareKeys', machine.target);
    }
    expect(await readGrant()).toMatchObject({ ok: true, result: { access: { accessState: 'ready' } } });
  }

  it('grants the separate requester access to the native Machine and leaves the outsider excluded', async () => {
    await shareMachineWithRequester();
    expect(await outsider.executeAsPerson('session.spawn_new', {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
      terminal: { mode: 'plain' },
    })).toMatchObject({ ok: false });
  });

  it('saves an authored branch and refuses a stale change without overwriting it (Presets and Crews U3, F5)', async () => {
    const child = { ...check, parentRowId: builder.rowId };
    const crew = { name: 'Release editor', lead, members: [builder, child] };
    const crewId = await createCrew(crew);
    const ownerId = readAccountIdFromToken(owner.credentials.token);
    const requesterId = readAccountIdFromToken(requester.credentials.token);
    if (!ownerId || !requesterId) throw new Error('Both Crew editors must be signed Accounts');
    await setUsername(fixture.server.baseUrl, owner.credentials.token, 'crew_owner');
    await setUsername(fixture.server.baseUrl, requester.credentials.token, 'crew_editor');
    await addFriend(fixture.server.baseUrl, owner.credentials.token, requesterId);
    await addFriend(fixture.server.baseUrl, requester.credentials.token, ownerId);
    succeeded(await owner.executeReviewed('artifact.access.grants.set', {
      artifactId: crewId, principal: { kind: 'account', accountId: requesterId }, accessLevel: 'edit',
    }), 'artifact.access.grants.set');
    const read = async (editor: Account) => succeeded(await editor.execute('crews.get' as ActionId, { crewId }), 'crews.get');
    const original = await read(requester);
    expect(original).toMatchObject({ crew, revision: expect.anything() });
    if (!isRecord(original) || !isRecord(original.crew) || !Array.isArray(original.crew.members)) {
      throw new Error('The saved Crew definition is missing');
    }
    const revision = ArtifactRevisionV1Schema.parse(original.revision);
    expect(await outsider.execute('crews.get' as ActionId, { crewId }))
      .toMatchObject({ ok: false, errorCode: 'crew_not_found' });
    const savedCrew = original.crew;
    const savedMembers: unknown[] = original.crew.members;
    const editSavedChild = (job: string) => ({
      ...savedCrew,
      members: savedMembers.map(row =>
        isRecord(row) && row.rowId === child.rowId ? { ...row, job } : row),
    });
    const edited = editSavedChild('Check the signed release notes');
    fixture.takeRequestObservations();
    succeeded(await owner.executeReviewed('crews.update' as ActionId, {
      crewId, crew: edited, expectedRevision: revision,
    }), 'crews.update');
    const writes = () => fixture.takeRequestObservations().filter(({ method, path }) =>
      ['POST', 'PUT', 'PATCH'].includes(method) && path.split('?')[0] === `/v1/artifacts/${crewId}`,
    );
    expect(writes()).toHaveLength(1);
    const committed = await read(owner);
    expect(committed).toMatchObject({ crew: edited });
    if (!isRecord(committed) || committed.revision == null) throw new Error('Missing saved Crew revision');
    const stale = editSavedChild('Check the unsigned release notes');
    expect(await requester.executeReviewed('crews.update' as ActionId, {
      crewId, crew: stale, expectedRevision: revision,
    })).toMatchObject({ ok: false, errorCode: 'version_mismatch' });
    expect(await read(owner)).toEqual(committed);
    expect(await read(requester)).toMatchObject({ crew: edited, revision: committed.revision });
  });

  it('delivers an admitted Session row edit only to its branch and later descendants (Presets and Crews U3 and U11, F11)', async () => {
    const reviewer = { ...builder, rowId: 'reviewer', label: 'Reviewer', job: 'Read through the release notes' };
    const crewId = await createCrew({ name: 'Working Crew', lead, members: [builder, reviewer, check] });
    const leadId = await spawn(crewId);
    const builderId = readSessionId(succeeded(await nativeAction(leadId, 'session.spawn_new', {
      crewRowId: builder.rowId,
    }), 'session.spawn_new'));
    const reviewerId = readSessionId(succeeded(await nativeAction(leadId, 'session.spawn_new', {
      crewRowId: reviewer.rowId,
    }), 'session.spawn_new'));
    const { rowId: _templateRowId, ...checkDraft } = check;
    const local = { ...checkDraft, job: 'Check Web release notes', parentRowId: builder.rowId };
    succeeded(await owner.executeReviewed('session.roles.add', { sessionId: builderId, row: local,
    }), 'session.roles.add');
    const { work } = await owner.readSessionMetadata(builderId);
    const roles = isRecord(work) ? work.sessionRolesV1 : null;
    const branch = isRecord(roles) ? roles.crew : null;
    const rows: unknown[] = isRecord(branch) && Array.isArray(branch.rows) ? branch.rows : [];
    const added = rows.find(row => isRecord(row) && row.job === local.job);
    if (!isRecord(added) || typeof added.rowId !== 'string') throw new Error('The Session edit did not commit a row identity');
    expect(added).toMatchObject({ ...local, parentRowId: builder.rowId });
    expect(await roster(leadId)).not.toContain(added.rowId);
    expect(await roster(reviewerId)).not.toContain(added.rowId);
    const descendantId = readSessionId(succeeded(await nativeAction(builderId, 'session.spawn_new', {
      directory: { kind: 'path', path: machine.workspaceDir },
    }), 'session.spawn_new'));
    expect(await roster(descendantId)).toContain(added.rowId);
    const delegated = await nativeAction(descendantId, 'subagents.delegate.start', {
      sessionId: descendantId, crewRowId: added.rowId, instructions: 'Check the release notes on this branch.',
    });
    expect(prepareActionCompletionV1(getActionSpec('subagents.delegate.start').completion, delegated))
      .toMatchObject({ kind: 'awaiting' });
  });

  // The retained guest lead's birth metadata omits the Crew roster.
  it.fails('starts and reports on the requester’s Crew from a Session on another Account’s Machine (Presets and Crews U3, F4)', async () => {
    await shareMachineWithRequester();
    const crewId = await createCrew({ name: 'Release Crew', lead, members: [builder, check] }, requester);
    const ownKey = await selectOwnAgentKey(requester, SYNTHETIC_CREDENTIAL_MARKER + randomUUID());
    artifactReads([crewId]);
    const leadId = await spawn(crewId, true, requester, ownKey);
    const readsOfCrew = () => artifactReads([crewId]);
    expect(readsOfCrew()).toHaveLength(1);
    const leadMetadata = await requester.readSessionMetadata(leadId);
    expect(await roster(leadId, requester)).toContain(builder.rowId);
    expect(readSessionBotV1(leadMetadata.bot)).toEqual({ kind: 'bot' });

    expect(await outsider.executeAsPerson('session.message.send', { sessionId: leadId, message: 'Run the release check.', reply: 'none' }))
      .toMatchObject({ ok: false });
    const beforeBuilderStart = (await readFakeClaudeLogEvents(nativeLog)).length;
    const childResult = await nativeAction(leadId, 'session.spawn_new', { crewRowId: builder.rowId }, requester);
    const childId = readSessionId(succeeded(childResult, 'session.spawn_new'));
    expect(childId).not.toBe(leadId);
    expect(await roster(childId, requester)).toContain(builder.instructions);
    expect(readsOfCrew()).toEqual([]);

    const direct = ExecutionRunStartResponseSchema.parse(succeeded(await nativeAction(childId, 'execution.run.start', {
      sessionId: childId, crewRowId: check.rowId, intent: 'delegate', instructions: 'Read the release notes.',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
    }, requester), 'execution.run.start'));
    expect(direct.runId).toBeTypeOf('string');
    const builderPrompts = (await readFakeClaudeLogEvents(nativeLog)).slice(beforeBuilderStart)
      .filter(event => event.type === 'startup_instructions');
    expect(builderPrompts).toContainEqual(expect.objectContaining({ text: expect.stringContaining(builder.instructions) }));
    expect(presetReads(fixture.takeRequestObservations())).toEqual([]);

    const actionId = 'subagents.delegate.start';
    const delegate = await nativeAction(childId, actionId, {
      sessionId: childId, crewRowId: check.rowId,
      instructions: 'Work Loop delegate: describe the file change and its check outcome.',
      notifyParentOnCompletion: true,
    }, requester);
    const prepared = prepareActionCompletionV1(getActionSpec(actionId).completion, delegate);
    if (prepared.kind !== 'awaiting') throw new Error(`Crew member's delegate did not retain a Run: ${prepared.kind}`);
    expect(prepared.state.awaitedRuns).toHaveLength(1);
    const runId = prepared.state.awaitedRuns?.[0]?.runId;
    if (!runId) throw new Error('Crew member returned no Run identity');
    expect(runId).not.toBe(direct.runId);
    const readRun = async () => ExecutionRunGetResponseSchema.parse(succeeded(
      await requester.execute('execution.run.get', { sessionId: childId, runId, includeStructured: true }), 'execution.run.get'));
    await waitFor(async () => (await readRun()).run.attention?.kind === 'user_action_required',
      { context: 'Crew worker question reaches Builder', timeoutMs: turnWaitMs });
    const pending = await readRun();
    expect(pending.run.attention?.requestIds).toHaveLength(1);
    const requestId = pending.run.attention?.requestIds[0];
    expect(succeeded(await requester.execute('session.user_action.answer', {
      sessionId: childId, requestId, answers: [{ question: 'path', answer: 'choice-1' }],
    }), 'session.user_action.answer')).toMatchObject({ ok: true });
    await waitFor(async () => (await readRun()).run.status === 'succeeded',
      { context: 'Crew worker publishes its structured report', timeoutMs: turnWaitMs });
    expect((await readRun()).structuredMeta?.payload).toMatchObject({ workerReport: {
      deliverables: [{ kind: 'check_outcome', name: 'worker verification', outcome: 'passed' }],
    } });
    await waitForFakeClaudeUserText(nativeLog, prompt => prompt.includes('FAKE_DELEGATE_SUMMARY_'), { timeoutMs: turnWaitMs });
    expect(readsOfCrew()).toEqual([]);

    const followUp = 'Check the release evidence again on the same worker.';
    const readWorker = () => fetchSessionV2(fixture.server.baseUrl, requester.auth.token, childId);
    const completedWorkerTurn = (await readWorker()).latestTurnId;
    expect(await nativeAction(leadId, 'session.message.send', { sessionId: childId, message: followUp, reply: 'none' }, requester))
      .toMatchObject({ ok: true });
    await waitFor(async () => {
      const current = await readWorker();
      return current.latestTurnId !== completedWorkerTurn && current.latestTurnStatus === 'completed';
    }, { context: 'the retained Crew worker completes the follow-up', timeoutMs: turnWaitMs });
    const transcript = await requester.execute('session.transcript.get', { sessionId: childId, roles: ['user'], maxCharsPerMessage: null });
    const messages = SessionTranscriptGetSemanticSuccessSchema.parse(succeeded(transcript, 'session.transcript.get'));
    expect(messages.items.filter(item => item.text === followUp)).toHaveLength(1);
    expect(fixture.takeRequestObservations().filter(({ method, path }) => method === 'POST' && path === '/v1/sessions')).toEqual([]);

    expect(await outsider.execute('execution.run.get', { sessionId: childId, runId, includeStructured: true }))
      .toMatchObject({ ok: false });
  }, 480_000);

  it('refuses a deleted Role at the member or lead admission that needs it (Presets and Crews U3, F4)', async () => {
    const authoredRole = RoleActionOutputSchemasV1['roles.create'].parse(succeeded(await owner.executeReviewed('roles.create', {
      role: { ...BUILT_IN_ROLES_V1.builder, name: 'Release notes reader' },
    }), 'roles.create'));
    const privateMember = { ...builder, roleId: authoredRole.roleId };
    const crewId = await createCrew({ name: 'Release with notes reader', lead, members: [privateMember] });
    const leadUsesRole = await createCrew({ name: 'Release notes lead', lead: { ...privateMember, rowId: lead.rowId }, members: [] });
    const leadId = await spawn(crewId);
    expect(await roster(leadId)).toContain(privateMember.rowId);
    succeeded(await owner.executeReviewed('roles.delete', { roleId: authoredRole.roleId,
      expectedRevision: authoredRole.revision }), 'roles.delete');

    fixture.takeRequestObservations();
    expect(await nativeAction(leadId, 'session.spawn_new', { crewRowId: privateMember.rowId })).toMatchObject({
      ok: false, errorCode: 'role_target_unavailable', effectAttempted: false,
    });
    expect(await owner.executeAsPerson('session.spawn_new', { crewId: leadUsesRole,
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' },
    })).toMatchObject({ ok: false, errorCode: 'role_target_unavailable', effectAttempted: false });
    expect(fixture.takeRequestObservations().filter(({ method, path }) => method === 'POST' && path === '/v1/sessions'))
      .toEqual([]);
    expect((await fetchSessionV2(fixture.server.baseUrl, owner.auth.token, leadId)).active).toBe(true);
  }, 480_000);

  it('selects the second Agent from the member Preset and keeps the launch read-only (Presets and Crews U1 and U3, F4)', async () => {
    const presetId = randomUUID();
    const now = Date.now();
    const targetKey = buildBackendTargetKeyV2(codex);
    const profile = {
      v: 3, id: presetId, name: 'Codex release reviewer', createdAt: now, updatedAt: now,
      startsAs: { kind: 'role', roleId: 'assistant' }, preferredAgentTargetKey: targetKey,
      defaultPermissionModeByTargetKey: { [targetKey]: 'read-only' },
    };
    const saved = succeeded(await owner.executeReviewed('launch_profiles.create', {
      expectedRevision: 'absent', profile,
    }), 'launch_profiles.create');
    if (!isRecord(saved) || typeof saved.revision !== 'number') throw new Error('Preset creation omitted its revision');
    const reviewer = { rowId: 'review', as: 'session', roleId: 'assistant', label: 'Reviewer',
      job: 'Read the release diff', instructions: 'Verify the release check output.',
      setup: { kind: 'preset', presetId, presetName: 'Codex release reviewer' } };
    const crewId = await createCrew({ name: 'Release implementation and review', lead, members: [builder, reviewer] });
    fixture.takeRequestObservations();
    const leadId = await spawn(crewId);
    expect(presetReads(fixture.takeRequestObservations())).toEqual([]);
    const reviewerId = readSessionId(succeeded(await nativeAction(leadId, 'session.spawn_new', {
      crewRowId: reviewer.rowId,
    }), 'session.spawn_new'));
    const admission = fixture.takeRequestObservations();
    expect(admission.filter(({ method, path }) => method === 'GET' && path.split('?')[0] === `/v1/artifacts/${crewId}`)).toEqual([]);
    // The lead's runner admits this one Preset; the daemon also refreshes its catalog when it starts the member.
    expect(presetRecordReads(admission)).toHaveLength(1);
    expect(await roster(reviewerId)).toContain(reviewer.instructions);
    const prompt = 'Review the release evidence in the current folder.';
    expect(await owner.executeAsPerson('session.message.send', { sessionId: reviewerId, message: prompt, reply: 'none' }))
      .toMatchObject({ ok: true, result: { status: 'accepted' } });
    // The member's own first turn may already be complete, so wait for this prompt before its turn's end.
    await waitFor(async () => (await readFakeCodexAppServerRequestLog(codexLog)).some(row => row.method === 'turn/start'
      && JSON.stringify(row.params?.input ?? []).includes(prompt)), { context: 'the reviewer\'s native Codex receives the prompt', timeoutMs: turnWaitMs });
    await waitFor(async () => (await fetchSessionV2(fixture.server.baseUrl, owner.auth.token, reviewerId))
      .latestTurnStatus === 'completed', { context: 'the reviewer finishes its native Codex turn', timeoutMs: turnWaitMs });
    expect(presetReads(fixture.takeRequestObservations())).toEqual([]);
    const requests = await readFakeCodexAppServerRequestLog(codexLog);
    expect(requests.filter(row => row.method === 'turn/start' && JSON.stringify(row.params?.input ?? []).includes(prompt)))
      .toHaveLength(1);
    expect(requests).toContainEqual(expect.objectContaining({ method: 'thread/start', params: expect.objectContaining({ permissions: ':read-only' }) }));

    const edited = succeeded(await owner.executeReviewed('launch_profiles.save', {
      id: presetId, expectedRevision: saved.revision,
      profile: { ...profile, updatedAt: Date.now(), startsAs: { kind: 'role', roleId: 'builder' } },
    }), 'launch_profiles.save');
    expect(edited).toMatchObject({ status: 'updated', id: presetId });
    fixture.takeRequestObservations();
    expect(await nativeAction(leadId, 'session.spawn_new', { crewRowId: reviewer.rowId }))
      .toMatchObject({ ok: false, effectAttempted: false });
    // This member is a Session, so a Run or delegation is refused for its kind before the Preset is read.
    expect(await nativeAction(leadId, 'execution.run.start', { sessionId: leadId, crewRowId: reviewer.rowId,
      intent: 'delegate', instructions: 'Review the release evidence after the Preset edit.',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
    })).toMatchObject({ ok: false, errorCode: 'crew_row_wrong_run_kind', effectAttempted: false });
    expect(await nativeAction(leadId, 'subagents.delegate.start', { sessionId: leadId, crewRowId: reviewer.rowId,
      instructions: 'Check the release evidence after the Preset edit.',
    })).toMatchObject({ ok: false, errorCode: 'crew_row_wrong_run_kind', effectAttempted: false });
    const refusedAdmissions = fixture.takeRequestObservations();
    expect(refusedAdmissions.filter(({ method, path }) => method === 'POST' && path === '/v1/sessions')).toEqual([]);
    expect(presetRecordReads(refusedAdmissions)).toHaveLength(1);
    expect((await readFakeCodexAppServerRequestLog(codexLog)).slice(requests.length)
      .filter(({ method }) => method === 'thread/start' || method === 'turn/start')).toEqual([]);
  }, 480_000);

  it('starts and reopens a member with the values of its row\'s Preset (Presets and Crews F4)', async () => {
    const token = `release-token-${randomUUID()}`;
    const { secretRef } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(succeeded(
      await owner.executeReviewed('secrets.create', { name: 'Release token', kind: 'token', value: token }), 'secrets.create'));
    const presetId = randomUUID();
    const now = Date.now();
    const profile = { v: 3, id: presetId, name: 'Release region', createdAt: now, updatedAt: now,
      preferredAgentTargetKey: buildBackendTargetKeyV2(claude),
      extraEnvironmentVariables: [{ name: 'RELEASE_REGION', value: 'eu-west' }],
      envVarRequirements: [{ name: 'RELEASE_TOKEN', kind: 'secret', required: true }] };
    const created = succeeded(await owner.executeReviewed('launch_profiles.create', {
      expectedRevision: 'absent', profile }), 'launch_profiles.create');
    if (!isRecord(created) || typeof created.revision !== 'number') throw new Error('Preset creation omitted its revision');
    succeeded(await owner.executeReviewed('launch_profiles.save', { id: presetId, expectedRevision: created.revision,
      profile, secretBindings: { RELEASE_TOKEN: secretRef } }), 'launch_profiles.save');
    const member = { ...builder, setup: { kind: 'preset', presetId, presetName: profile.name } };
    const leadId = await spawn(await createCrew({ name: 'Regional release', lead, members: [member] }, owner), false, owner);
    const memberId = readSessionId(succeeded(await nativeAction(leadId, 'session.spawn_new', { crewRowId: member.rowId }, owner),
      'session.spawn_new'));

    const readLaunchValues = async (prompt: string) => {
      expect(await owner.executeAsPerson('session.message.send', { sessionId: memberId, message: prompt, reply: 'none' }))
        .toMatchObject({ ok: true, result: { status: 'accepted' } });
      await waitForFakeClaudeUserText(nativeLog, text => text.includes(prompt), { timeoutMs: turnWaitMs });
      const events = await readFakeClaudeLogEvents(nativeLog);
      const received = events.find(event => event.type === 'sdk_stdin' && JSON.stringify(event).includes(prompt));
      const launch = events.find(event => event.type === 'invocation' && event.invocationId === received?.invocationId);
      return { launchId: received?.invocationId, values: launch?.environmentAttestation };
    };
    const present = (value: string) => ({ present: true, byteLength: value.length,
      sha256: createHash('sha256').update(value).digest('hex') });
    const expected = { RELEASE_REGION: present('eu-west'), RELEASE_TOKEN: present(token) };
    const first = await readLaunchValues('Report the release region.');
    expect(first.values).toEqual(expected);

    expect(await owner.executeAsPerson('session.stop', { sessionId: memberId })).toMatchObject({ ok: true });
    const reopened = await readLaunchValues('Report the release region again.');
    expect(reopened.launchId).not.toBe(first.launchId);
    expect(reopened.values).toEqual(expected);
    // The person chose a Crew, so the member doesn't say it was started from that Preset.
    expect((await owner.readSessionMetadata(memberId)).profileId ?? null).toBeNull();
  }, 480_000);

  it('attaches the member Role automation with its own Session birth (Presets and Crews U7 and U3, F10)', async () => {
    const ref = 'builtin:review-and-converge';
    const habit = SessionInitialTriggerV1Schema.parse({ target: { kind: 'workflow', ref },
      trigger: { kind: 'sessionLifecycle', enabled: true, events: ['parentTurnCompleted'], policy: { kind: 'everyMatch' } } });
    const role = RoleActionOutputSchemasV1['roles.create'].parse(succeeded(await owner.executeReviewed('roles.create', {
      role: { ...BUILT_IN_ROLES_V1.builder, name: 'Release Builder with review', automations: [habit] },
    }), 'roles.create'));
    const crewId = await createCrew({ name: 'Release and review', lead, members: [{ ...builder, roleId: role.roleId }] });
    const leadId = await spawn(crewId);
    fixture.takeRequestObservations();
    const memberId = readSessionId(succeeded(await nativeAction(leadId, 'session.spawn_new', {
      crewRowId: builder.rowId,
    }), 'session.spawn_new'));
    const list = async (sessionId: string) => WorkflowTriggerListResultV1Schema.parse(succeeded(
      await owner.execute('workflow.trigger.list', { lifetimeSession: { sessionId } }), 'workflow.trigger.list')).sets
      .filter(set => set.target?.kind === 'workflow' && set.target.ref === ref).flatMap(set => set.triggers);
    expect(await list(memberId)).toEqual([expect.objectContaining({ kind: 'sessionLifecycle', events: ['parentTurnCompleted'] })]);
    expect(await list(leadId)).toEqual([]);
    expect(fixture.takeRequestObservations().filter(({ method, path }) => method === 'POST' && path === '/v3/automations'))
      .toEqual([]);
  }, 480_000);

  // The lead Agent's referenced Crew start is refused with pq_account_foreign_machine.
  it.fails('keeps inline and referenced branches scoped for a requester on another Account’s Machine (Presets and Crews U3, F13)', async () => {
    await shareMachineWithRequester();
    const apiCheck = { ...check, rowId: 'api-check', job: 'Check the API release' };
    const apiCrewId = await createCrew({ name: 'API Crew', lead, members: [apiCheck] }, requester);
    const apiLead = { rowId: 'api-lead', as: 'session', label: 'API lead', job: 'Lead the API release',
      instructions: 'Use the API changelog.', setup: { kind: 'crew', crewId: apiCrewId, crewName: 'API Crew' } };
    const crewId = await createCrew({ name: 'Release branches', lead,
      members: [builder, { ...check, parentRowId: builder.rowId }, apiLead] }, requester);
    const ownKey = await selectOwnAgentKey(requester, SYNTHETIC_CREDENTIAL_MARKER + randomUUID());
    const leadId = await spawn(crewId, false, requester, ownKey);
    artifactReads([crewId, apiCrewId]);
    const apiId = readSessionId(succeeded(await nativeAction(leadId, 'session.spawn_new', {
      crewRowId: apiLead.rowId,
    }, requester), 'session.spawn_new'));
    expect(artifactReads([crewId, apiCrewId])).toEqual([apiCrewId]);
    const apiRoster = await roster(apiId, requester);
    expect(apiRoster).toContain(apiLead.instructions);
    expect(apiRoster).toContain(apiCheck.rowId);
    expect(apiRoster).not.toContain(builder.rowId);
    const hidden = await nativeAction(apiId, 'subagents.delegate.start', { sessionId: apiId, crewRowId: check.rowId,
      instructions: 'This row belongs to the Web branch.' }, requester);
    expect(hidden).toMatchObject({ ok: false, errorCode: 'crew_row_unavailable' });

    const builderId = readSessionId(succeeded(await nativeAction(leadId, 'session.spawn_new', {
      crewRowId: builder.rowId,
    }, requester), 'session.spawn_new'));
    const delegate = await nativeAction(builderId, 'subagents.delegate.start', {
      sessionId: builderId, crewRowId: check.rowId, instructions: 'Check the Web release evidence.',
    }, requester);
    expect(prepareActionCompletionV1(getActionSpec('subagents.delegate.start').completion, delegate))
      .toMatchObject({ kind: 'awaiting' });
    expect(artifactReads([crewId, apiCrewId])).toEqual([]);
  }, 480_000);

  it('lets the existing work depth stop a cycle of Crew references (Presets and Crews U3, F13)', async () => {
    const branch = (crewId: string, crewName: string) => ({ ...builder, setup: { kind: 'crew', crewId, crewName } });
    const webCrewId = await createCrew({ name: 'Web release', lead, members: [builder] });
    const apiCrewId = await createCrew({ name: 'API release', lead, members: [branch(webCrewId, 'Web release')] });
    const saved = succeeded(await owner.execute('crews.get' as ActionId, { crewId: webCrewId }), 'crews.get');
    if (!isRecord(saved)) throw new Error('The saved Web Crew is unavailable');
    succeeded(await owner.executeReviewed('crews.update' as ActionId, { crewId: webCrewId,
      expectedRevision: saved.revision, crew: { name: 'Web release', lead, members: [branch(apiCrewId, 'API release')] },
    }), 'crews.update');
    const anchor = 'delegation.workDepthLimit';
    const original = succeeded(await owner.execute('settings.get', { anchor }), 'settings.get');
    if (!isRecord(original)) throw new Error('The Account work depth is unavailable');
    succeeded(await owner.executeReviewed('settings.set', { anchor, value: 2 }), 'settings.set');
    try {
      let sessionId = await spawn(webCrewId);
      for (let depth = 1; depth <= 2; depth += 1) {
        sessionId = readSessionId(succeeded(await nativeAction(sessionId, 'session.spawn_new', {
          crewRowId: builder.rowId,
        }), 'session.spawn_new'));
      }
      fixture.takeRequestObservations();
      expect(await nativeAction(sessionId, 'session.spawn_new', { crewRowId: builder.rowId }))
        .toMatchObject({ ok: false, errorCode: 'work_depth_exceeded' });
      expect(fixture.takeRequestObservations().filter(({ method, path }) => method === 'POST' && path === '/v1/sessions'))
        .toEqual([]);
    } finally {
      succeeded(await owner.executeReviewed('settings.set', { anchor, value: original.value }), 'settings.set');
    }
  }, 480_000);

  it('applies the allowed-Role policy to the referenced Crew lead before launch (Presets and Crews U3, F13)', async () => {
    const nested = await createCrew({ name: 'Orchestrated release branch', lead, members: [check] });
    const inline = { ...builder, roleId: 'builder' };
    const reference = { ...inline, rowId: 'other-lead', setup: { kind: 'crew', crewId: nested, crewName: 'Orchestrated release branch' } };
    const outer = await createCrew({ name: 'Release branches', lead, members: [inline, reference] });
    const anchor = 'actions.createSession.allowedRoleIds';
    const original = succeeded(await owner.execute('settings.get', { anchor }), 'settings.get');
    if (!isRecord(original)) throw new Error('The Account Role policy is unavailable');
    succeeded(await owner.executeReviewed('settings.set', { anchor, value: ['builder'] }), 'settings.set');
    try {
      const sessionId = await spawn(outer);
      readSessionId(succeeded(await nativeAction(sessionId, 'session.spawn_new', { crewRowId: inline.rowId }), 'session.spawn_new'));
      fixture.takeRequestObservations();
      expect(await nativeAction(sessionId, 'session.spawn_new', { crewRowId: reference.rowId })).toMatchObject({
        ok: false, errorCode: 'policy_denied_field', details: { field: 'roleId' },
      });
      expect(fixture.takeRequestObservations().filter(({ method, path }) => method === 'POST' && path === '/v1/sessions'))
        .toEqual([]);
    } finally {
      succeeded(await owner.executeReviewed('settings.set', { anchor, value: original.value }), 'settings.set');
    }
  }, 480_000);
});
