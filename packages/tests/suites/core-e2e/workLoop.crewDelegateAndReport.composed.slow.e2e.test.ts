import { createHash, randomUUID } from 'node:crypto';
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises';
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
import { SharedSavedSecretMutationOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import { HomeGovernancePolicyProjectionV1Schema, HomeGovernanceProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { readSessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { PROFILE_RECORD_READ_ROUTE_V1, PROFILE_ROWS_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { DelegateOutputV1Schema } from '@happier-dev/protocol/messages/structured/delegateOutputV1';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { SessionInitialTriggerV1Schema, WorkflowTriggerListResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { prepareSavedSecretResourceCreateForOperation } from '../../../../apps/cli/src/settings/secrets/hydrateSavedSecretCatalog';
import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { readDaemonState } from '../../src/testkit/daemon/daemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { selectOwnAgentKey, SYNTHETIC_CREDENTIAL_MARKER } from '../../src/testkit/ownAgentKey';
import { resolveTestDbProvider } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor, waitForApi } from '../../src/testkit/timing';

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

function readDelegateRun(result: ActionExecuteResult): string {
  const prepared = prepareActionCompletionV1(getActionSpec('subagents.delegate.start').completion, result);
  if (prepared.kind !== 'awaiting') {
    const failure = prepared.kind === 'failed' ? { code: prepared.errorCode, reason: prepared.error } : {};
    throw new Error(`The Builder did not retain a Run: ${prepared.kind} ${JSON.stringify(failure)}`);
  }
  expect(prepared.state.awaitedRuns).toHaveLength(1);
  const runId = prepared.state.awaitedRuns?.[0]?.runId;
  if (!runId) throw new Error('The Builder returned no Run identity');
  return runId;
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
  let nativeExecutable: string;
  let codexLog: string;
  let releaseBackgroundQuestionTurn: string;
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
      serverEnv: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' },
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
      captureEnvironmentKeys: ['RELEASE_REGION', 'RELEASE_TOKEN', 'ANTHROPIC_API_KEY'], logFullStdin: true, captureStartupInstructions: true, scenario: 'delegate-evidence-json' });
    nativeLog = native.logPath;
    nativeExecutable = native.executablePath;
    codexLog = join(testDir, 'codex-native-requests.jsonl');
    releaseBackgroundQuestionTurn = join(testDir, 'release-background-question-turn');
    const codexExecutable = await writeFakeCodexAppServerScript({ dir: testDir, requestLogPath: codexLog,
      assistantReply: 'The release evidence is ready for review.', distinctThreadStarts: true,
      asyncQuestionPrompt: 'B-13 background question',
      holdTurn: { text: 'B-13 background question', untilFile: releaseBackgroundQuestionTurn } });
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
    launch: Partial<Awaited<ReturnType<typeof selectOwnAgentKey>>> & { permissionMode?: 'yolo' } = {},
    computer = machine,
  ) {
    const started = await author.executeAsPerson('session.spawn_new', { ...launch, crewId, keepRunningAsBot,
      executionTarget: computer.target, directory: { kind: 'path', path: computer.workspaceDir }, terminal: { mode: 'plain' } });
    const joined = await joinSessionStart(author, computer.target.serverId, started);
    return readSessionId(succeeded(joined, 'session.spawn_new'));
  }

  async function nativeAction(sessionId: string, actionId: ActionId, input: unknown, author = owner) {
    const previous = await fetchSessionV2(fixture.server.baseUrl, author.auth.token, sessionId);
    const result = await fixture.executeSessionMcpAction(author, { sessionId, logPath: nativeLog }, actionId, input);
    await waitForApi(async () => {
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
    await waitForApi(async () => (await fetchSessionV2(fixture.server.baseUrl, owner.auth.token, sessionId))
      .latestTurnStatus === 'completed', { context: 'ordinary native turn settles', timeoutMs: turnWaitMs });
  });

  it.each(['owner', 'guest', 'session', 'two helpers'] as const)('routes Codex background answers for %s', async (scenario) => {
    await rm(releaseBackgroundQuestionTurn, { force: true });
    const isRun = scenario !== 'session';
    const questions = Array.from({ length: scenario === 'two helpers' ? 2 : 1 }, () => {
      const marker = randomUUID();
      return { title: `Which environment for ${marker}?`, prompt: `B-13 background question ${marker}`,
        answer: `Staging, confirmed by the ${scenario} ${randomUUID()}` };
    });
    const started = await owner.executeAsPerson('session.spawn_new', {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' },
      agentTarget: isRun ? claude : codex,
    });
    const sessionId = readSessionId(succeeded(await joinSessionStart(owner, machine.target.serverId, started), 'session.spawn_new'));
    const answerer = scenario === 'guest' ? requester : owner;
    if (answerer !== owner) {
      const accountId = readAccountIdFromToken(answerer.auth.token);
      const ownerId = readAccountIdFromToken(owner.auth.token);
      if (!accountId || !ownerId) throw new Error('Expected the two fixture Account identities');
      await Promise.all([
        setUsername(fixture.server.baseUrl, owner.auth.token, 'codex_question_owner'),
        setUsername(fixture.server.baseUrl, answerer.auth.token, 'codex_question_guest'),
      ]);
      await addFriend(fixture.server.baseUrl, owner.auth.token, accountId);
      await addFriend(fixture.server.baseUrl, answerer.auth.token, ownerId);
      expect(await owner.executeAsPerson('session.access.grant.set', {
        sessionId, subject: { kind: 'account', accountId }, accessLevel: 'edit', canApprovePermissions: true,
      })).toMatchObject({ ok: true });
    }

    const runIds: string[] = [];
    for (const { prompt } of questions) {
      if (isRun) {
        const started = succeeded(await nativeAction(sessionId, 'execution.run.start', {
          sessionId, intent: 'agent', backendTarget: codex, instructions: prompt,
          retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
          permissionMode: 'default', connectedServices: 'native', modelId: 'gpt-5.4',
        }), 'execution.run.start');
        runIds.push(ExecutionRunStartResponseSchema.parse(started).runId);
      } else {
        expect(await owner.executeAsPerson('session.message.send', { sessionId, message: prompt, reply: 'none' }))
          .toMatchObject({ ok: true, result: { status: 'accepted' } });
      }
    }

    const readCodexInputs = async () => (await readFakeCodexAppServerRequestLog(codexLog))
      .filter(({ method }) => method === 'turn/start' || method === 'turn/steer');
    const readAskers = async () => {
      const inputs = await readCodexInputs();
      return questions.map(({ prompt }) => inputs.find(row =>
        JSON.stringify(row.params?.input ?? []).includes(prompt))?.params?.threadId);
    };
    await waitFor(async () => (await readAskers()).every(thread => typeof thread === 'string'), {
      context: 'each Codex question comes from a distinct observed native thread', timeoutMs: turnWaitMs,
    });
    const askers = await readAskers();
    expect(new Set(askers).size).toBe(questions.length);

    await answerer.withPersonActionClient(async (execute, _compose, openSession) => {
      const answerQuestion = async (requestId: string, answer: string, occurrence?: { createdAt: number; turnId?: string }) => {
        const result = await execute('session.user_action.answer', {
          sessionId, requestId,
          ...(occurrence ? { requestCreatedAt: occurrence.createdAt, turnId: occurrence.turnId } : {}),
          answers: [{ question: 'async-question-0', values: [], freeText: answer }],
        });
        expect(result).toMatchObject({ ok: true, result: { ok: true } });
      };
      if (isRun) {
        const readPendingRunQuestions = async () => Promise.all(runIds.map(async runId => {
          const result = succeeded(await owner.execute('execution.run.get', { sessionId, runId }), 'execution.run.get');
          const { run } = ExecutionRunGetResponseSchema.parse(result);
          if (run.attention?.kind !== 'user_action_required') return undefined;
          expect(run.attention.requestIds).toHaveLength(1);
          expect(run.attention.requests).toHaveLength(1);
          return run.attention.requests?.[0];
        }));
        await waitFor(async () => (await readPendingRunQuestions()).every(Boolean), {
          context: 'all helpers have published pending questions at the same time', timeoutMs: turnWaitMs,
        });
        const requests = await readPendingRunQuestions();
        expect(new Set(requests.map(request => request?.requestId)).size).toBe(questions.length);
        for (const [index, { answer }] of questions.entries()) {
          const request = requests[index];
          if (!request) throw new Error('Expected the Run question to remain pending until answered');
          await answerQuestion(request.requestId, answer, { createdAt: request.createdAt });
        }
      } else {
        const page = await openSession(sessionId);
        try {
          const { title, answer } = questions[0]!;
          const readCard = async () => (await page.questions()).find(row => JSON.stringify(row.arguments).includes(title));
          await waitFor(async () => Boolean(await readCard()), {
            context: 'the Session Agent has a pending question card', timeoutMs: turnWaitMs,
          });
          const card = await readCard();
          if (!card?.createdAt) throw new Error('Expected a dated question occurrence from the card');
          await answerQuestion(card.id, answer, { createdAt: card.createdAt, turnId: card.turnId });
        } finally { page.close(); }
      }
    });

    await writeFile(releaseBackgroundQuestionTurn, '');
    const recipients = async () => {
      const inputs = await readCodexInputs();
      const leadEvents = await readFakeClaudeLogEvents(nativeLog);
      return questions.map(({ answer }) => {
        const threads = inputs.filter(row => JSON.stringify(row.params?.input ?? []).includes(answer))
          .map(row => ({
            thread: row.params?.threadId,
            nativeReply: JSON.stringify(row.params?.input ?? []).includes('<send_user_message_question_reply>'),
          }));
        for (const row of leadEvents) {
          if (row.type !== 'sdk_stdin' || typeof row.userText !== 'string' || !row.userText.includes(answer)) continue;
          threads.push({ thread: 'lead Session', nativeReply: row.userText.includes('<send_user_message_question_reply>') });
        }
        return threads;
      });
    };
    await waitFor(async () => (await recipients()).every(threads => threads.length > 0), {
      context: 'an Agent receives each answer', timeoutMs: turnWaitMs,
    });
    expect(await recipients(), 'each answer belongs to the Agent that asked its question')
      .toEqual(askers.map(thread => [{ thread, nativeReply: true }]));
  });

  async function roster(sessionId: string, author = owner): Promise<string> {
    const { work } = await author.readSessionMetadata(sessionId);
    return JSON.stringify(isRecord(work) ? work.sessionRolesV1 ?? null : null);
  }

  function artifactReads(crewIds: string[], requests = fixture.takeRequestObservations()): string[] {
    const direct = requests.flatMap(({ method, path }) => method === 'GET'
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

  async function shareMachineWithRequester(recipient = requester, custodian = owner, computer = machine) {
    const ownerId = readAccountIdFromToken(owner.credentials.token);
    const requesterId = readAccountIdFromToken(recipient.credentials.token);
    if (!ownerId || !requesterId) throw new Error('Expected both signed Crew Account identities');
    const readGrant = () => recipient.execute('machines.access.grants.list', computer.target);
    const existing = await readGrant();
    if (existing.ok && MachineAccessGrantsListResponseV1Schema.safeParse(existing.result).data?.access.accessState === 'ready') return;
    const team = await owner.executeAsPerson('teams.create', {
      v: 1, name: 'Release collaborators', initialOwnerAccountId: ownerId, requestKey: randomUUID(),
    });
    const { id: teamId } = TeamCreationResultV1Schema.parse(succeeded(team, 'teams.create'));
    if (custodian !== owner) {
      const custodianId = readAccountIdFromToken(custodian.credentials.token);
      if (!custodianId) throw new Error('Expected the Machine custodian’s signed Account identity');
      succeeded(await owner.executeAsPerson('teams.members.add', { v: 1, teamId,
        accountId: custodianId, role: 'member', historyAccess: 'all_existing' }), 'teams.members.add');
    }
    expect(await owner.executeAsPerson('teams.members.add', { v: 1, teamId,
      accountId: requesterId, role: 'member', historyAccess: 'all_existing' })).toMatchObject({ ok: true });
    const grant = await custodian.executeAsPerson('machines.access.grant.set', {
      ...computer.target, principal: { kind: 'account', accountId: requesterId }, level: 'view', accessClass: 'full',
    });
    expect(grant, JSON.stringify(grant)).toMatchObject({ ok: true, result: { kind: 'saved' } });
    const access = await readGrant();
    if (access.ok && MachineAccessGrantsListResponseV1Schema.parse(access.result).access?.accessState === 'key_pending') {
      await custodian.executeAsPerson('machines.access.prepareKeys', computer.target);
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

  it('refuses outsider input before it reaches the requester’s Crew lead', async () => {
    await shareMachineWithRequester();
    const crewId = await createCrew({ name: 'Release Crew', lead, members: [builder, check] }, requester);
    const ownKey = await selectOwnAgentKey(requester, SYNTHETIC_CREDENTIAL_MARKER + randomUUID());
    const leadId = await spawn(crewId, true, requester, ownKey);
    expect(await roster(leadId, requester)).toContain(builder.rowId);
    expect(readSessionBotV1((await requester.readSessionMetadata(leadId)).bot)).toEqual({ kind: 'bot' });

    const outsiderText = 'Run the release check.';
    const outsiderSend = await outsider.executeAsPerson('session.message.send', {
      sessionId: leadId, message: outsiderText, reply: 'none',
    });
    expect(outsiderSend).toEqual({ ok: true, result: { status: 'rejected', code: 'session_input_target_unavailable' } });

    const controlText = 'Crew fixture control: finish the ordinary Session turn.';
    expect(await requester.executeAsPerson('session.message.send', {
      sessionId: leadId, message: controlText, reply: 'none',
    })).toMatchObject({ ok: true, result: { status: 'accepted' } });
    await waitForFakeClaudeUserText(nativeLog, text => text.includes(controlText), { timeoutMs: turnWaitMs });
    const inputs = (await readFakeClaudeLogEvents(nativeLog))
      .filter(event => event.type === 'sdk_stdin' && event.hasUserText === true)
      .map(event => event.userText ?? event.userTextPreview);
    expect(inputs).not.toContainEqual(expect.stringContaining(outsiderText));

    const transcript = await requester.execute('session.transcript.get', {
      sessionId: leadId, roles: ['user'], maxCharsPerMessage: null,
    });
    const messages = SessionTranscriptGetSemanticSuccessSchema.parse(succeeded(transcript, 'session.transcript.get'));
    expect(messages.items.map(item => item.text)).toContainEqual(expect.stringContaining(controlText));
    expect(messages.items.map(item => item.text)).not.toContainEqual(expect.stringContaining(outsiderText));
  }, 480_000);

  it.each(['subagents.delegate.start', 'execution.run.start', 'session.spawn_new'] as const)(
    'uses the retained encrypted guest Crew row through %s', async actionId => {
      await shareMachineWithRequester();
      const releaseBuilder = { rowId: 'local-builder', as: 'session', label: 'Local Builder',
        ...(actionId === 'subagents.delegate.start' ? { roleId: 'builder' } : {}),
        job: 'Build the local release', instructions: 'Verify the local manifest before publishing.' };
      const crewId = await createCrew({ name: 'Local Release Crew', lead, members: [releaseBuilder, check] }, requester);
      const ownKey = await selectOwnAgentKey(requester, SYNTHETIC_CREDENTIAL_MARKER + randomUUID());
      const leadId = await spawn(crewId, true, requester, { ...ownKey, permissionMode: 'yolo' });
      expect(await roster(leadId, requester)).toContain(releaseBuilder.rowId);

      const selector = { crewRowId: releaseBuilder.rowId };
      if (actionId === 'session.spawn_new') {
        expect(await nativeAction(leadId, actionId, selector, requester)).toMatchObject({ ok: false,
          errorCode: 'pq_account_foreign_machine', error: expect.stringContaining('subagents.delegate.start') });
        return;
      }
      const row = await nativeAction(leadId, actionId, { ...selector, sessionId: leadId,
        instructions: 'Check the local release manifest.',
        ...(actionId === 'execution.run.start' ? { intent: 'delegate', retentionPolicy: 'resumable',
          runClass: 'long_lived', ioMode: 'request_response' } : {}) }, requester);
      if (actionId === 'execution.run.start') {
        expect(ExecutionRunStartResponseSchema.parse(succeeded(row, actionId)).runId).toBeTypeOf('string');
        return;
      }
      const prepared = prepareActionCompletionV1(getActionSpec(actionId).completion, row);
      const failure = row.ok ? undefined : { code: row.errorCode, reason: isRecord(row.details) ? row.details.reason : undefined };
      expect(prepared, JSON.stringify(failure)).toMatchObject({ kind: 'awaiting',
        state: { awaitedRuns: [expect.objectContaining({ runId: expect.any(String) })] } });
    }, 480_000);

  it.each(['encrypted guest', 'plain guest', 'machine owner'] as const)('starts a Crew Run from the %s’s Session', async placement => {
    let person = placement === 'machine owner' ? owner : requester;
    let computer = machine;
    if (placement === 'plain guest') {
      const { policy } = HomeGovernanceProjectionV1Schema.parse(succeeded(
        await owner.executeAsPerson('home.governance.get', {}), 'home.governance.get'));
      HomeGovernancePolicyProjectionV1Schema.parse(succeeded(await owner.executeAsPerson('home.policy.set', {
        expectedRevision: policy.revision, confirmWidening: true,
        authenticationPolicy: { v: 1, permittedAccountModes: ['e2ee', 'plain'], recommendedProvisioningMode: 'plain' },
      }), 'home.policy.set'));
      person = await fixture.createAccount('plain-personal-crew-requester', { encryptionMode: 'plain' });
      const custodian = await fixture.createAccount('plain-personal-crew-custodian', { encryptionMode: 'plain' });
      computer = await fixture.enrollDaemon(custodian, { env: { HAPPIER_CLAUDE_PATH: nativeExecutable } });
      await shareMachineWithRequester(person, custodian, computer);
    } else if (person !== owner) {
      await shareMachineWithRequester(person, owner, computer);
    }
    const documentText = `Requester release instructions ${randomUUID()}`;
    const roleId = placement === 'machine owner' ? 'builder' : await person.withPersonActionClient(async execute => {
      const document = succeeded(await execute('prompt_doc.create', {
        title: 'Release instructions', markdown: documentText,
      }), 'prompt_doc.create');
      if (!isRecord(document) || typeof document.artifactId !== 'string') throw new Error('Prompt document has no id');
      return RoleActionOutputSchemasV1['roles.create'].parse(succeeded(await execute('roles.create', {
        role: { ...BUILT_IN_ROLES_V1.builder, name: 'Personal release builder', instructions: [
          ...BUILT_IN_ROLES_V1.builder.instructions,
          { kind: 'reference', scope: 'user_prompt', id: 'release-instructions', enabled: true, required: true,
            ref: { kind: 'doc', artifactId: document.artifactId } },
        ] },
      }), 'roles.create')).roleId;
    });
    const runRow = { ...builder, as: 'subagent', roleId };
    const crewId = await createCrew({ name: 'Personal Release Crew', lead, members: [runRow] }, person);
    const sessionId = await person.withPersonActionClient(async execute => {
      const launch = placement === 'encrypted guest'
        ? await selectOwnAgentKey(person, SYNTHETIC_CREDENTIAL_MARKER + randomUUID())
        : { agentTarget: claude, permissionMode: 'default', approvalProfileId: null,
          connectedServices: { v: 2, bindingsByServiceId: {} } };
      const birth = await execute('session.spawn_new', {
        ...launch, crewId, executionTarget: computer.target,
        directory: { kind: 'path', path: computer.workspaceDir }, terminal: { mode: 'plain' },
      });
      const joined = await joinSessionStart({ executeAsPerson: execute }, computer.target.serverId, birth);
      const details = !joined.ok && isRecord(joined.details) ? joined.details : {};
      if (!joined.ok) throw new Error(`Session birth refused: ${joined.errorCode} (${String(details.reason ?? details.code ?? 'no typed reason')})`);
      return readSessionId(joined.result);
    });
    const start = { sessionId, intent: 'delegate', permissionMode: 'default', retentionPolicy: 'resumable',
      runClass: 'bounded', ioMode: 'request_response', notifyParentOnCompletion: false };
    const location = { defaultSessionId: sessionId, executionRunTargetMachineId: computer.target.machineId };
    if (placement === 'encrypted guest') {
      const accountRow = { ...runRow, roleId: 'builder', rowId: randomUUID() };
      await createCrew({ name: 'Owner Release Crew', lead, members: [accountRow] });
      expect(await person.executeAsPerson('subagents.delegate.start', {
        sessionId, crewRowId: accountRow.rowId, instructions: 'Check the release.', retentionPolicy: 'resumable',
      }, location)).toMatchObject({ ok: false, errorCode: 'crew_row_unavailable' });
    }
    const named = await person.executeAsPerson('execution.run.start', {
      ...start, backendTarget: claude, instructions: 'Named Agent control turn.',
    }, location);
    ExecutionRunStartResponseSchema.parse(succeeded(named, 'Named Agent start'));
    const instructions = `Work Loop delegate: describe the release change and its check outcome. ${randomUUID()}`;
    const started = await person.executeAsPerson('subagents.delegate.start', {
      sessionId, crewRowId: runRow.rowId, instructions, retentionPolicy: 'resumable', notifyParentOnCompletion: false,
    }, location);
    const runId = readDelegateRun(started);
    await waitForFakeClaudeUserText(nativeLog, prompt => prompt.includes(instructions) && prompt.includes(runRow.instructions)
      && (placement === 'machine owner' || prompt.includes(documentText)), { timeoutMs: turnWaitMs });
    const address = { sessionId, runId };
    const readRun = async () => ExecutionRunGetResponseSchema.parse(succeeded(
      await person.executeAsPerson('execution.run.get', { ...address, includeStructured: true }, location), 'execution.run.get'));
    let requestId: string | undefined;
    await waitFor(async () => {
      requestId = (await readRun()).run.attention?.requestIds[0];
      return requestId !== undefined;
    }, { context: 'the Crew Run asks its requester', timeoutMs: turnWaitMs });
    succeeded(await person.executeAsPerson('session.user_action.answer', {
      sessionId, requestId, answers: [{ question: 'path', answer: 'choice-1' }],
    }, location), 'session.user_action.answer');
    await waitFor(async () => {
      const { run } = await readRun();
      if (run.status === 'running') return false;
      expect(run.status).toBe('succeeded');
      return true;
    }, { context: 'the Crew Run reports to its requester', timeoutMs: turnWaitMs, failFast: true });
    const reopened = await readRun();
    expect(reopened.run).toMatchObject({ runId, status: 'succeeded' });
    expect(reopened.structuredMeta?.kind).toBe('delegate_output.v1');
    expect(DelegateOutputV1Schema.parse(reopened.structuredMeta?.payload).summary).toMatch(/^FAKE_DELEGATE_SUMMARY_/);
  }, 480_000);

  it('starts and reports on the requester’s Crew from a Session on another Account’s Machine (Presets and Crews U3, F4)', async () => {
    const computer = await fixture.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: nativeExecutable } });
    await shareMachineWithRequester(requester, owner, computer);
    const crewId = await createCrew({ name: 'Release Crew', lead, members: [builder, check] }, requester);
    const ownKey = await selectOwnAgentKey(requester, SYNTHETIC_CREDENTIAL_MARKER + randomUUID());
    artifactReads([crewId]);
    const leadId = await spawn(crewId, true, requester, { ...ownKey, permissionMode: 'yolo' }, computer);
    expect(artifactReads([crewId])).toHaveLength(1);
    const leadMetadata = await requester.readSessionMetadata(leadId);
    expect(await roster(leadId, requester)).toContain(builder.rowId);
    expect(readSessionBotV1(leadMetadata.bot)).toEqual({ kind: 'bot' });

    const leadPrompt = 'Release Crew lead: wait for the Builder report.';
    expect(await requester.executeAsPerson('session.message.send', { sessionId: leadId, message: leadPrompt, reply: 'none' }))
      .toMatchObject({ ok: true, result: { status: 'accepted' } });
    await waitForFakeClaudeUserText(nativeLog, prompt => prompt.includes(leadPrompt), { timeoutMs: turnWaitMs });
    const leadInvocation = (await readFakeClaudeLogEvents(nativeLog)).find(event =>
      event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(leadPrompt))?.invocationId;
    if (typeof leadInvocation !== 'string') throw new Error('The control turn did not identify the lead Agent');
    await waitForApi(async () => (await fetchSessionV2(fixture.server.baseUrl, requester.auth.token, leadId)).latestTurnStatus === 'completed',
      { context: 'the lead finishes its control turn', timeoutMs: turnWaitMs });
    expect(await readFakeClaudeLogEvents(nativeLog)).toContainEqual(expect.objectContaining({
      type: 'startup_instructions', text: expect.stringContaining('subagents.delegate.start {"crewRowId":"builder"}'),
    }));

    const daemonPid = computer.daemon.state.pid;
    fixture.requestProxy!.dropConnections();
    let lostControl = false;
    await waitFor(async () => {
      const state = await readDaemonState(computer.homeDir);
      if (state?.pid !== daemonPid) return false;
      if (state.machineControlReady === false) lostControl = true;
      return lostControl && state.machineControlReady === true;
    }, { context: 'the Crew machine reconnects to Home', timeoutMs: turnWaitMs });
    expect(await nativeAction(leadId, 'session.spawn_new', { crewRowId: builder.rowId }, requester))
      .toMatchObject({ ok: false, errorCode: 'pq_account_foreign_machine', error: expect.stringContaining('subagents.delegate.start') });

    const actionId = 'subagents.delegate.start';
    const workspacePath = join(computer.workspaceDir, 'return.md');
    const original = 'Evidence from the requester’s Build Run';
    await writeFile(workspacePath, original);
    const instructions = 'Work Loop delegate: describe the file change and its check outcome. Return return.md.';
    const delegate = await nativeAction(leadId, actionId, {
      sessionId: leadId, crewRowId: builder.rowId, instructions,
      permissionMode: 'default', notifyParentOnCompletion: true,
    }, requester);
    const runId = readDelegateRun(delegate);

    const readRun = async () => ExecutionRunGetResponseSchema.parse(succeeded(
      await requester.execute('execution.run.get', { sessionId: leadId, runId, includeStructured: true }), 'execution.run.get'));
    await waitFor(async () => (await readRun()).run.attention?.kind === 'user_action_required',
      { context: 'the Builder question reaches the lead Session', timeoutMs: turnWaitMs });
    const builderPrompt = (await readFakeClaudeLogEvents(nativeLog)).find(event => event.type === 'sdk_stdin'
      && event.invocationId !== leadInvocation && typeof event.userText === 'string' && event.userText.includes(instructions));
    expect(builderPrompt).toMatchObject({ userText: expect.stringContaining(builder.instructions) });
    const pending = await readRun();
    expect(pending.run.attention?.requestIds).toHaveLength(1);
    const requestId = pending.run.attention?.requestIds[0];
    const leadTurnId = (await fetchSessionV2(fixture.server.baseUrl, requester.auth.token, leadId)).latestTurnId;
    expect(succeeded(await requester.execute('session.user_action.answer', {
      sessionId: leadId, requestId, answers: [{ question: 'path', answer: 'choice-1' }],
    }), 'session.user_action.answer')).toMatchObject({ ok: true });
    await waitFor(async () => {
      const result = await readRun();
      if (result.run.status === 'running') return false;
      expect(result.run.status).toBe('succeeded');
      expect(result.structuredMeta?.kind).toBe('delegate_output.v1');
      expect(result.structuredMeta?.payload, JSON.stringify(result.structuredMeta?.payload)).toMatchObject({ workerReport: {
        deliverables: [
          { kind: 'check_outcome', name: 'worker verification', outcome: 'passed' },
          { kind: 'artifact', artifactId: expect.any(String), bodyVersion: expect.any(Number), sourcePath: 'return.md' },
        ],
      } });
      return true;
    }, { context: 'the Builder finishes and publishes its structured report', timeoutMs: turnWaitMs });
    const report = DelegateOutputV1Schema.parse((await readRun()).structuredMeta?.payload);
    const file = report.workerReport?.deliverables?.[1];
    if (file?.kind !== 'artifact' || file.bodyVersion === undefined) throw new Error('Missing returned Artifact edition');
    const address = { artifactId: file.artifactId, revision: { bodyVersion: file.bodyVersion } };
    expect(report.summary).toContain('FAKE_DELEGATE_SUMMARY_');
    await waitForFakeClaudeUserText(nativeLog, prompt => prompt.includes(report.summary) && prompt.includes(file.artifactId),
      { invocationId: leadInvocation, timeoutMs: turnWaitMs });
    await waitForApi(async () => {
      const session = await fetchSessionV2(fixture.server.baseUrl, requester.auth.token, leadId);
      return session.latestTurnId !== leadTurnId && session.latestTurnStatus === 'completed';
    }, { context: 'the lead finishes handling the Builder report', timeoutMs: turnWaitMs });
    expect((await readFakeClaudeLogEvents(nativeLog)).filter(event => event.type === 'sdk_stdin'
      && event.invocationId === leadInvocation && typeof event.userText === 'string'
      && event.userText.includes(report.summary))).toHaveLength(1);

    const outside = join(computer.workspaceDir, '..', 'outside-crew-session');
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, 'return.md'), 'Synthetic file outside the guest Session');
    const outsideInstructions = 'Work Loop delegate: check a different work folder. Return return.md.';
    const outsideStart = ExecutionRunStartResponseSchema.parse(succeeded(await nativeAction(leadId, 'execution.run.start', {
      sessionId: leadId, crewRowId: builder.rowId, intent: 'delegate', instructions: outsideInstructions, cwd: outside,
      permissionMode: 'default', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
      notifyParentOnCompletion: false,
    }, requester), 'guest start with a folder outside the Session'));
    const readOutsideRun = async () => ExecutionRunGetResponseSchema.parse(succeeded(
      await requester.execute('execution.run.get', { sessionId: leadId, runId: outsideStart.runId, includeStructured: true }), 'execution.run.get'));
    await waitFor(async () => (await readOutsideRun()).run.attention?.kind === 'user_action_required',
      { context: 'the outside Run reaches its question', timeoutMs: turnWaitMs });
    const outsideEvents = await readFakeClaudeLogEvents(nativeLog);
    const workerInput = outsideEvents.find(event => event.type === 'sdk_stdin'
      && event.invocationId !== leadInvocation && typeof event.userText === 'string' && event.userText.includes(outsideInstructions));
    expect(workerInput?.invocationId).toBeTypeOf('string');
    const outsideInvocation = outsideEvents.find(event => event.type === 'invocation' && event.invocationId === workerInput?.invocationId);
    expect(await realpath(String(outsideInvocation?.cwd))).toBe(await realpath(outside));
    const outsideRequestId = (await readOutsideRun()).run.attention?.requestIds[0];
    expect(succeeded(await requester.execute('session.user_action.answer', {
      sessionId: leadId, requestId: outsideRequestId, answers: [{ question: 'path', answer: 'choice-1' }],
    }), 'session.user_action.answer')).toMatchObject({ ok: true });
    await waitFor(async () => (await readOutsideRun()).run.status === 'succeeded',
      { context: 'the outside Run finishes successfully', timeoutMs: turnWaitMs });
    expect((await readOutsideRun()).structuredMeta?.payload).toMatchObject({ workerReport: { deliverables: [
      { kind: 'check_outcome', name: 'worker verification', outcome: 'passed' },
      { kind: 'workspace_file', sessionId: leadId, path: 'return.md', notKept: { code: 'artifact_source_forbidden' } },
    ] } });

    const direct = ExecutionRunStartResponseSchema.parse(succeeded(await nativeAction(leadId, 'execution.run.start', {
      sessionId: leadId, crewRowId: check.rowId, intent: 'delegate', instructions: 'Read the release notes.',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', notifyParentOnCompletion: false,
    }, requester), 'direct native Crew start'));
    expect(direct.runId).not.toBe(runId);
    const observations = fixture.takeRequestObservations();
    expect(observations.filter(({ method, path }) => method === 'POST' && path === '/v1/sessions')).toEqual([]);
    expect(artifactReads([crewId], observations)).toEqual([]);
    expect(presetReads(observations)).toEqual([]);

    expect(await outsider.execute('execution.run.get', { sessionId: leadId, runId, includeStructured: true }))
      .toMatchObject({ ok: false });

    await writeFile(workspacePath, 'The requester’s later working copy');
    await computer.daemon.stop();
    const reopen = (author: Account) => author.withPersonActionClient(execute => execute('artifact.get', address));
    const reopened = await reopen(requester);
    expect(reopened, JSON.stringify(reopened)).toMatchObject({
      ok: true, result: { artifact: { artifactId: file.artifactId,
        revision: { bodyVersion: file.bodyVersion }, access: 'owner', body: original } },
    });
    expect(await reopen(owner)).toMatchObject({ ok: false });
  }, 480_000);

  it('starts an encrypted guest’s own library Crew rows on the borrowed Machine', async () => {
    await shareMachineWithRequester();
    const roleInstructions = 'Follow the guest’s signed release checklist.';
    const role = RoleActionOutputSchemasV1['roles.create'].parse(succeeded(await requester.executeReviewed('roles.create', {
      role: { ...BUILT_IN_ROLES_V1.builder, name: 'Guest release reader', instructions: roleInstructionsFromTextV1(roleInstructions) },
    }), 'roles.create'));
    const presetId = randomUUID();
    const now = Date.now();
    const created = succeeded(await requester.executeReviewed('launch_profiles.create', { expectedRevision: 'absent', profile: {
      v: 3, id: presetId, name: 'Guest release setup', createdAt: now, updatedAt: now,
      preferredAgentTargetKey: buildBackendTargetKeyV2(claude),
      envVarRequirements: [{ name: 'RELEASE_TOKEN', kind: 'secret', required: true }],
    } }), 'launch_profiles.create');
    if (!isRecord(created) || typeof created.revision !== 'number') throw new Error('Preset creation omitted its revision');
    const token = randomUUID();
    const resourceId = randomUUID();
    const accountId = readAccountIdFromToken(requester.credentials.token);
    if (!accountId) throw new Error('Guest Account identity missing');
    succeeded(await requester.executeReviewed('secrets.shared.create', await prepareSavedSecretResourceCreateForOperation({
      credentials: requester.credentials, accountId, accountMode: 'e2ee', resourceId,
      displayName: 'Guest release token', kind: 'token', value: token, serverHttpBaseUrl: fixture.server.baseUrl,
    })), 'secrets.shared.create');
    succeeded(await requester.executeReviewed('launch_profiles.save', { id: presetId, expectedRevision: created.revision,
      profile: { v: 3, id: presetId, name: 'Guest release setup', createdAt: now, updatedAt: now,
        preferredAgentTargetKey: buildBackendTargetKeyV2(claude),
        envVarRequirements: [{ name: 'RELEASE_TOKEN', kind: 'secret', required: true }] },
      secretBindings: { RELEASE_TOKEN: formatSharedSavedSecretRefV1(resourceId) },
    }), 'launch_profiles.save');
    const nestedCrewId = await createCrew({ name: 'Guest API Crew', lead, members: [] }, requester);
    const roleRow = { ...builder, rowId: 'guest-role', label: 'Guest reader', roleId: role.roleId };
    const presetRow = { ...builder, rowId: 'guest-preset', label: 'Guest reviewer',
      setup: { kind: 'preset', presetId, presetName: 'Guest release setup' } };
    const nestedRow = { ...builder, rowId: 'guest-crew', label: 'Guest API lead',
      setup: { kind: 'crew', crewId: nestedCrewId, crewName: 'Guest API Crew' } };
    const members = [builder, roleRow, presetRow, nestedRow];
    const leadInstructions = `Coordinate the guest release ${randomUUID()}.`;
    const crewId = await createCrew({ name: 'Guest release Crew', lead: { ...lead, instructions: leadInstructions }, members }, requester);
    const agentKeyId = randomUUID();
    const agentKey = SharedSavedSecretMutationOutputV1Schema.parse(succeeded(await requester.executeReviewed('secrets.shared.create',
      await prepareSavedSecretResourceCreateForOperation({
        credentials: requester.credentials, accountId, accountMode: 'e2ee', resourceId: agentKeyId,
        displayName: 'Guest Agent key', kind: 'apiKey', value: SYNTHETIC_CREDENTIAL_MARKER + randomUUID(),
        serverHttpBaseUrl: fixture.server.baseUrl,
      })), 'secrets.shared.create'));
    const ownKey = { secretReferenceOverlay: { v: 1 as const,
      bindings: { ANTHROPIC_API_KEY: { ref: formatSharedSavedSecretRefV1(agentKeyId), revision: agentKey.revision } } } };
    const { prompt, starts, leadId } = await requester.withPersonActionClient(async (execute, compose) => {
      const [{ createElement }, { renderScreen }, { NewSessionStartAsContent }] = await Promise.all([
        import('react'),
        import('../../../../apps/ui/sources/dev/testkit/render/renderScreen'),
        import('../../../../apps/ui/sources/components/sessions/new/startAs/NewSessionStartAsContent'),
      ]);
      let chosenCrewId: string | null = null;
      const picker = await renderScreen(createElement(NewSessionStartAsContent, {
        maxHeight: 600, presentation: 'sheet', serverId: machine.target.serverId, requestClose: () => {},
        profilesListProps: { customProfiles: [], favoriteProfileIds: [], onFavoriteProfileIdsChange: () => {},
          selectedProfileId: null, machineId: machine.target.machineId },
        crewSelection: { value: null, onChange: id => { chosenCrewId = id; }, keepRunningAsBot: false,
          onKeepRunningAsBotChange: () => {}, selectedCrew: null, selectedCrewMark: null,
          selectedCrewFailed: false, retrySelectedCrew: () => {}, project: null },
      }));
      let leadId: string;
      try {
        const row = `start-as-row:crew:${crewId}`;
        await waitFor(() => picker.findByTestId(row) !== null, { context: 'the new Session picker lists the guest Crew' });
        await picker.pressByTestIdAsync(row);
        expect(chosenCrewId).toBe(crewId);
        const started = await execute('session.spawn_new', { ...ownKey, crewId: chosenCrewId,
          executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
          permissionMode: 'yolo', terminal: { mode: 'plain' } });
        leadId = readSessionId(succeeded(await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, started), 'session.spawn_new'));
      } finally {
        await picker.unmount();
      }

      const readLead = () => fetchSessionV2(fixture.server.baseUrl, requester.auth.token, leadId);
      const leadPrompt = 'Guest release lead: wait for the Crew availability check.';
      await compose(leadId, leadPrompt);
      await waitForFakeClaudeUserText(nativeLog, text => text.includes(leadPrompt), { timeoutMs: turnWaitMs });
      const prompt = (await readFakeClaudeLogEvents(nativeLog)).find(event => event.type === 'startup_instructions'
        && typeof event.text === 'string' && event.text.includes(leadInstructions))?.text;
      if (typeof prompt !== 'string') throw new Error('The guest’s lead did not receive startup instructions');
      await waitForApi(async () => (await readLead()).latestTurnStatus === 'completed',
        { context: 'the guest lead finishes its first turn', timeoutMs: turnWaitMs });

      const starts = [];
      for (const { rowId } of members) {
        const previous = await readLead();
        try {
          starts.push(await fixture.executeSessionMcpAction(requester, { sessionId: leadId, logPath: nativeLog },
            'subagents.delegate.start', { crewRowId: rowId, instructions: `Check the release notes for ${rowId}.`,
              notifyParentOnCompletion: false }, { sendPrompt: execute }));
        } catch (error) {
          const events = await readFakeClaudeLogEvents(nativeLog);
          const reachedAgent = events.some(event => event.type === 'sdk_stdin' && typeof event.userText === 'string'
            && event.userText.includes('SESSION_MCP_ACTION_JSON:') && event.userText.includes(`"crewRowId":"${rowId}"`));
          throw new Error(`Crew row ${rowId} did not return an Action result (request reached Agent: ${reachedAgent})`, { cause: error });
        }
        await waitForApi(async () => {
          const current = await readLead();
          return current.latestTurnId !== previous.latestTurnId && current.latestTurnStatus === 'completed';
        }, { context: `the guest lead completes the turn for Crew row ${rowId}`, timeoutMs: turnWaitMs });
      }
      return { prompt, starts, leadId };
    });
    readDelegateRun(starts[0]!);
    const actionId = 'subagents.delegate.start';
    const input = { crewRowId: presetRow.rowId, instructions: 'Check the release boundary.' };
    expect(await nativeAction(leadId, actionId, { ...input, crewRowId: 'off-roster' }, requester))
      .toMatchObject({ ok: false, errorCode: 'crew_row_unavailable' });
    const anotherLead = await spawn(await createCrew({ name: 'Different guest Crew', lead, members: [builder] }, requester),
      false, requester, { ...ownKey, permissionMode: 'yolo' });
    expect(await nativeAction(anotherLead, actionId, input, requester))
      .toMatchObject({ ok: false, errorCode: 'crew_row_unavailable' });
    expect(await owner.executeAsPerson(actionId, { ...input, sessionId: leadId })).toMatchObject({ ok: false });
    expect(starts[3]).toMatchObject({
      ok: false, errorCode: 'crew_content_unavailable', effectAttempted: false, details: { crewId: nestedCrewId },
    });
    readDelegateRun(starts[1]!);
    readDelegateRun(starts[2]!);
    expect(await nativeAction(leadId, 'execution.run.start', {
      ...input, sessionId: leadId, runnerAgentTarget: codex, intent: 'delegate',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
      notifyParentOnCompletion: false,
    }, requester)).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    const rolePrompt = await waitForFakeClaudeUserText(nativeLog, text =>
      text.includes(`Check the release notes for ${roleRow.rowId}.`) && !text.includes('SESSION_MCP_ACTION_JSON:'), { timeoutMs: turnWaitMs });
    const presetPrompt = await waitForFakeClaudeUserText(nativeLog, text =>
      text.includes(`Check the release notes for ${presetRow.rowId}.`) && !text.includes('SESSION_MCP_ACTION_JSON:'), { timeoutMs: turnWaitMs });
    const events = await readFakeClaudeLogEvents(nativeLog);
    expect(events.filter(event => event.invocationId === events.find(event => event.type === 'sdk_stdin' && event.userText === rolePrompt)?.invocationId)
      .some(event => JSON.stringify(event).includes(roleInstructions))).toBe(true);
    expect(events.find(event => event.type === 'invocation' && event.invocationId === events.find(event => event.type === 'sdk_stdin' && event.userText === presetPrompt)?.invocationId))
      .toMatchObject({ environmentAttestation: { RELEASE_TOKEN: { present: true, byteLength: token.length,
        sha256: createHash('sha256').update(token).digest('hex') } } });
    const offered = members.filter(({ rowId }) => prompt.includes(`subagents.delegate.start {"crewRowId":"${rowId}"}`)).map(({ rowId }) => rowId);
    expect(offered).toEqual(members.filter((_, index) => starts[index]?.ok).map(({ rowId }) => rowId));
    expect(prompt).toContain(`${nestedRow.label} can't be started here: `);
  });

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
    // The daemon opens one addressed Preset for the lead's start. Launch values come from the catalog route.
    expect(presetRecordReads(admission)).toHaveLength(1);
    expect(await roster(reviewerId)).toContain(reviewer.instructions);
    const prompt = 'Review the release evidence in the current folder.';
    expect(await owner.executeAsPerson('session.message.send', { sessionId: reviewerId, message: prompt, reply: 'none' }))
      .toMatchObject({ ok: true, result: { status: 'accepted' } });
    // The member's own first turn may already be complete, so wait for this prompt before its turn's end.
    await waitFor(async () => (await readFakeCodexAppServerRequestLog(codexLog)).some(row => row.method === 'turn/start'
      && JSON.stringify(row.params?.input ?? []).includes(prompt)), { context: 'the reviewer\'s native Codex receives the prompt', timeoutMs: turnWaitMs });
    await waitForApi(async () => (await fetchSessionV2(fixture.server.baseUrl, owner.auth.token, reviewerId))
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
      .toMatchObject({ ok: false, errorCode: 'target_unavailable', effectAttempted: false,
        details: { reason: 'profile_unavailable', presetId } });
    const refusedSession = fixture.takeRequestObservations();
    expect(presetRecordReads(refusedSession)).toHaveLength(1);
    // This member is a Session, so each Run start is refused before opening its Preset.
    expect(await nativeAction(leadId, 'execution.run.start', { sessionId: leadId, crewRowId: reviewer.rowId,
      intent: 'delegate', instructions: 'Review the release evidence after the Preset edit.',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
    })).toMatchObject({ ok: false, errorCode: 'crew_row_wrong_run_kind', effectAttempted: false });
    const refusedRun = fixture.takeRequestObservations();
    expect(presetRecordReads(refusedRun)).toEqual([]);
    expect(await nativeAction(leadId, 'subagents.delegate.start', { sessionId: leadId, crewRowId: reviewer.rowId,
      instructions: 'Check the release evidence after the Preset edit.',
    })).toMatchObject({ ok: false, errorCode: 'crew_row_wrong_run_kind', effectAttempted: false });
    const refusedDelegation = fixture.takeRequestObservations();
    expect(presetRecordReads(refusedDelegation)).toEqual([]);
    const refusedAdmissions = [...refusedSession, ...refusedRun, ...refusedDelegation];
    expect(refusedAdmissions.filter(({ method, path }) => method === 'POST' && path === '/v1/sessions')).toEqual([]);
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
      const values = launch?.environmentAttestation;
      return { launchId: received?.invocationId, values: isRecord(values) ? {
        RELEASE_REGION: values.RELEASE_REGION, RELEASE_TOKEN: values.RELEASE_TOKEN,
      } : undefined };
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

  it('resumes with its original Agent, model, permission and instructions after the Preset changes or is deleted', async () => {
    const instructions = 'Check the release evidence against the signed checklist.';
    const role = RoleActionOutputSchemasV1['roles.create'].parse(succeeded(await owner.executeReviewed('roles.create', {
      role: { ...BUILT_IN_ROLES_V1.builder, name: 'Release checklist reviewer', instructions: roleInstructionsFromTextV1(instructions) },
    }), 'roles.create'));
    const presetId = randomUUID();
    const agentTargetKey = buildBackendTargetKeyV2(claude);
    const modelId = 'claude-sonnet-4-5';
    const token = randomUUID();
    const { secretId, secretRef } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(succeeded(
      await owner.executeReviewed('secrets.create', { name: 'Checklist token', kind: 'token', value: token }), 'secrets.create'));
    const { secrets: [secret] } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.list'].parse(succeeded(
      await owner.executeReviewed('secrets.list', { secretId }), 'secrets.list'));
    if (!secret) throw new Error('The owner could not read the revision of the new saved secret');
    const now = Date.now();
    const profile = { v: 3, id: presetId, name: 'Release checklist Preset', createdAt: now, updatedAt: now,
      startsAs: { kind: 'role', roleId: role.roleId }, preferredAgentTargetKey: agentTargetKey,
      preferredModelSelection: { v: 2, updatedAt: now, ref: { source: 'native', agentTargetKey, modelId } },
      defaultPermissionModeByTargetKey: { [agentTargetKey]: 'read-only' },
      envVarRequirements: [{ name: 'RELEASE_TOKEN', kind: 'secret', required: true }] };
    const created = succeeded(await owner.executeReviewed('launch_profiles.create', { expectedRevision: 'absent', profile }), 'launch_profiles.create');
    if (!isRecord(created) || typeof created.revision !== 'number') throw new Error('Preset creation omitted its revision');

    const saved = succeeded(await owner.executeReviewed('launch_profiles.save', { id: presetId, expectedRevision: created.revision,
      profile, secretBindings: { RELEASE_TOKEN: secretRef } }), 'launch_profiles.save');
    if (!isRecord(saved) || typeof saved.revision !== 'number') throw new Error('Preset save omitted its revision');

    const started = await owner.executeAsPerson('session.spawn_new', { profileId: presetId, executionTarget: machine.target,
      directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' } });
    const birth = await joinSessionStart(owner, machine.target.serverId, started);
    if (!birth.ok) throw new Error(`Session birth refused: ${JSON.stringify(birth)}`);
    const sessionId = readSessionId(birth.result);
    const readSession = () => fetchSessionV2(fixture.server.baseUrl, owner.auth.token, sessionId);
    let lastInvocationId: unknown;
    let observedThrough = 0;
    const turn = async (prompt: string) => {
      const previousTurnId = (await readSession()).latestTurnId;
      expect(await owner.executeAsPerson('session.message.send', { sessionId, message: prompt, reply: 'none' }))
        .toMatchObject({ ok: true, result: { status: 'accepted' } });
      await waitForFakeClaudeUserText(nativeLog, text => text.includes(prompt), { timeoutMs: turnWaitMs });
      await waitForApi(async () => {
        const session = await readSession();
        return session.latestTurnId !== previousTurnId && session.latestTurnStatus === 'completed';
      }, { context: 'the original Agent completes the turn', timeoutMs: turnWaitMs });
      const events = (await readFakeClaudeLogEvents(nativeLog)).slice(observedThrough);
      observedThrough += events.length;
      const received = events.find(event => event.type === 'sdk_stdin' && JSON.stringify(event).includes(prompt));
      expect(received?.invocationId).toBeTypeOf('string');
      expect(received?.invocationId).not.toBe(lastInvocationId);
      lastInvocationId = received?.invocationId;
      expect(events.find(event => event.type === 'invocation' && event.invocationId === lastInvocationId))
        .toMatchObject({ mode: 'sdk', argv: expect.arrayContaining(['--model', modelId, '--permission-mode', 'plan']),
          environmentAttestation: { RELEASE_TOKEN: { present: true, sha256: createHash('sha256').update(token).digest('hex') } } });
      expect(events).toContainEqual(expect.objectContaining({ type: 'startup_instructions', text: expect.stringContaining(instructions) }));
      expect(await owner.readSessionMetadata(sessionId)).toMatchObject({ profileId: presetId, permissionMode: 'read-only',
        modelSelectionIntentV2: { ref: { agentTargetKey, modelId } } });
    };
    const stop = async () => {
      expect(await owner.executeAsPerson('session.stop', { sessionId })).toMatchObject({ ok: true });
      await waitForApi(async () => !(await readSession()).active, { context: 'the Session stops at Home', timeoutMs: turnWaitMs });
    };
    const reopen = async () => {
      const result = await owner.executeAsPerson('session.open', { sessionId, intent: 'resume' });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    };

    await turn('Check the release before the Preset changes.');
    await stop();
    const replacementKey = buildBackendTargetKeyV2(codex);
    const edited = succeeded(await owner.executeReviewed('launch_profiles.save', { id: presetId, expectedRevision: saved.revision,
      profile: { ...profile, updatedAt: Date.now(), startsAs: { kind: 'role', roleId: 'orchestrator' },
        preferredAgentTargetKey: replacementKey, preferredModelSelection: { v: 2, updatedAt: Date.now(),
          ref: { source: 'native', agentTargetKey: replacementKey, modelId: 'gpt-5.3-codex' } },
        defaultPermissionModeByTargetKey: { [replacementKey]: 'default' } },
    }), 'launch_profiles.save');
    if (!isRecord(edited) || typeof edited.revision !== 'number') throw new Error('Preset edit omitted its revision');
    await reopen();
    await turn('Continue after changing the Preset.');
    await stop();
    expect(succeeded(await owner.executeReviewed('launch_profiles.delete', { id: presetId, expectedRevision: edited.revision }),
      'launch_profiles.delete')).toMatchObject({ status: 'updated' });
    await reopen();
    await turn('Continue after deleting the Preset.');
    await stop();

    expect(succeeded(await owner.executeReviewed('secrets.delete', { secretId, expectedUpdatedAt: secret.updatedAt }),
      'secrets.delete')).toMatchObject({ deleted: true });
    const refused = await owner.executeAsPerson('session.open', { sessionId, intent: 'resume' });
    expect(refused, JSON.stringify(refused)).toMatchObject({
      ok: false,
      details: { errorDetail: { kind: 'provider_error', providerError: {
        code: 'provider_secret_missing', missingPresetSecret: { requirementName: 'RELEASE_TOKEN' },
      } } },
    });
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

  it('keeps inline and referenced branches scoped for a requester on another Account’s Machine (Presets and Crews U3, F13)', async () => {
    await shareMachineWithRequester();
    const apiCheck = { ...check, rowId: 'api-check', job: 'Check the API release' };
    const apiCrewId = await createCrew({ name: 'API Crew', lead, members: [apiCheck] }, requester);
    const apiLead = { rowId: 'api-lead', as: 'session', label: 'API lead', job: 'Lead the API release',
      instructions: 'Use the API changelog.', setup: { kind: 'crew', crewId: apiCrewId, crewName: 'API Crew' } };
    const codexKey = buildBackendTargetKeyV2(codex);
    const reviewer = { ...builder, rowId: 'reviewer', label: 'Reviewer',
      setup: { kind: 'custom', setup: { preferredAgentTargetKey: codexKey } } };
    const crewId = await createCrew({ name: 'Release branches', lead,
      members: [builder, { ...check, parentRowId: builder.rowId }, apiLead, reviewer] }, requester);
    const ownKey = await selectOwnAgentKey(requester, SYNTHETIC_CREDENTIAL_MARKER + randomUUID());
    const leadId = await spawn(crewId, false, requester, { ...ownKey, permissionMode: 'yolo' });
    artifactReads([crewId, apiCrewId]);

    const actionId = 'subagents.delegate.start';
    const refusedCrew = await nativeAction(leadId, actionId, { sessionId: leadId, crewRowId: apiLead.rowId,
      instructions: 'Check the API release evidence.' }, requester);
    expect(refusedCrew).toMatchObject({ ok: false, errorCode: 'crew_content_unavailable',
      effectAttempted: false, details: { crewId: apiCrewId } });
    const hidden = await nativeAction(leadId, actionId, { sessionId: leadId, crewRowId: check.rowId,
      instructions: 'This row belongs inside the Builder branch.' }, requester);
    expect(hidden).toMatchObject({ ok: false, errorCode: 'crew_row_unavailable' });
    expect(await nativeAction(leadId, actionId, { sessionId: leadId, crewRowId: apiCheck.rowId,
      instructions: 'This row belongs to the API Crew.' }, requester))
      .toMatchObject({ ok: false, errorCode: 'crew_row_unavailable' });

    const requestsBefore = await readFakeCodexAppServerRequestLog(codexLog);
    const codexInput = { sessionId: leadId, instructions: 'Review the release evidence in Codex.',
      notifyParentOnCompletion: false };
    const completion = getActionSpec(actionId).completion;
    const ordinary = prepareActionCompletionV1(completion, await nativeAction(leadId, actionId, {
      ...codexInput, backendTargetKeys: [codexKey],
    }, requester));
    const named = prepareActionCompletionV1(completion, await nativeAction(leadId, actionId, {
      ...codexInput, crewRowId: reviewer.rowId,
    }, requester));
    for (const result of [ordinary, named]) {
      expect(result).toMatchObject({ kind: 'failed', errorCode: 'execution_run_child_choice_required',
        error: "Choose a model and an account for this Run. Its Agent can't use the ones of its starter.", noRunsLaunched: true });
    }
    expect(ordinary).toMatchObject({ value: { delegates: [], perEngineOutcome: [{ outcome: 'launch_failed',
      details: { childChoice: { agentTargetKey: codexKey, parentRouteCompatibility: 'incompatible' } } }] } });
    const namedAccount = {
      ...codexInput,
      modelId: 'gpt-5.3-codex',
      connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'private-codex' },
      } },
    };
    for (const selector of [{ backendTargetKeys: [codexKey] }, { crewRowId: reviewer.rowId }]) {
      const result = await nativeAction(leadId, actionId, { ...namedAccount, ...selector }, requester);
      const explicit = prepareActionCompletionV1(completion, result);
      if (explicit.kind === 'failed') {
        expect(explicit).toMatchObject({ errorCode: 'connected_account_not_lent', noRunsLaunched: true });
        continue;
      }
      const runId = readDelegateRun(result);
      await waitFor(async () => {
        const { run } = ExecutionRunGetResponseSchema.parse(succeeded(await requester.execute('execution.run.get', {
          sessionId: leadId, runId,
        }), 'execution.run.get'));
        if (run.status === 'running') return false;
        expect(run).toMatchObject({ status: 'failed', error: {
          code: 'connected_account_not_lent', inputDispatch: 'not_attempted',
        } });
        return true;
      }, { context: 'the Run refuses an account that was not lent to the Session', timeoutMs: turnWaitMs, failFast: true });
    }
    expect(await readFakeCodexAppServerRequestLog(codexLog)).toHaveLength(requestsBefore.length);

    const delegate = await nativeAction(leadId, actionId, { sessionId: leadId, crewRowId: builder.rowId,
      instructions: 'Check the Web release evidence.' }, requester);
    readDelegateRun(delegate);
    expect(artifactReads([crewId, apiCrewId])).toEqual([]);
  }, 480_000);

  it('settles both nested Crew branches for their Plain Account requester on another Account’s Machine', async () => {
    const home = HomeGovernanceProjectionV1Schema.parse(succeeded(
      await owner.executeAsPerson('home.governance.get', {}), 'home.governance.get'));
    HomeGovernancePolicyProjectionV1Schema.parse(succeeded(await owner.executeAsPerson('home.policy.set', {
      expectedRevision: home.policy.revision, confirmWidening: true,
      authenticationPolicy: { v: 1, permittedAccountModes: ['e2ee', 'plain'], recommendedProvisioningMode: 'plain' },
    }), 'home.policy.set'));
    const recipient = await fixture.createAccount('plain-crew-requester', { encryptionMode: 'plain' });
    const custodian = await fixture.createAccount('plain-crew-machine-custodian', { encryptionMode: 'plain' });
    const computer = await fixture.enrollDaemon(custodian, { env: { HAPPIER_CLAUDE_PATH: nativeExecutable } });
    await shareMachineWithRequester(recipient, custodian, computer);
    const ownValue = SYNTHETIC_CREDENTIAL_MARKER + randomUUID();
    const ownKey = await selectOwnAgentKey(recipient, ownValue);
    const apiCheck = { ...check, rowId: 'api-check', job: 'Check the API release' };
    const webCheck = { ...check, rowId: 'web-check', job: 'Check the Web release', parentRowId: builder.rowId };
    const apiCrewId = await createCrew({ name: 'API release', lead, members: [apiCheck] }, recipient);
    const apiLead = { ...builder, rowId: 'api-lead', label: 'API lead',
      setup: { kind: 'crew', crewId: apiCrewId, crewName: 'API release' } };
    const crewId = await createCrew({ name: 'Release branches', lead, members: [builder, webCheck, apiLead] }, recipient);
    const parentId = await recipient.withPersonActionClient(async execute => {
      const started = await execute('session.spawn_new', {
        crewId, executionTarget: computer.target, directory: { kind: 'path', path: computer.workspaceDir },
        agentTarget: claude, permissionMode: 'default', approvalProfileId: null,
        connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
      });
      const joined = await joinSessionStart({ executeAsPerson: execute }, computer.target.serverId, started);
      if (!joined.ok) {
        const details = isRecord(joined.details) ? joined.details : {};
        throw new Error(`Borrowed Plain Crew lead refused: ${joined.errorCode} (${String(details.reason ?? details.code ?? 'no typed reason')})`);
      }
      return readSessionId(joined.result);
    });
    artifactReads([crewId, apiCrewId]);

    const startBranch = async (crewRowId: string) => readSessionId(succeeded(
      await nativeAction(parentId, 'session.spawn_new', { crewRowId }, recipient), 'session.spawn_new'));
    const webId = await startBranch(builder.rowId);
    expect(artifactReads([crewId, apiCrewId])).toEqual([]);
    const apiId = await startBranch(apiLead.rowId);
    expect(artifactReads([crewId, apiCrewId])).toEqual([apiCrewId]);

    for (const [sessionId, allowed, hidden] of [[webId, webCheck, apiCheck], [apiId, apiCheck, webCheck]] as const) {
      expect(await roster(sessionId, recipient)).toContain(allowed.rowId);
      expect(await roster(sessionId, recipient)).not.toContain(hidden.rowId);
      expect(await nativeAction(sessionId, 'subagents.delegate.start', {
        sessionId, crewRowId: hidden.rowId, instructions: hidden.job,
      }, recipient)).toMatchObject({ ok: false, errorCode: 'crew_row_unavailable' });
      const instructions = `Work Loop delegate: describe the file change and its check outcome. ${allowed.rowId} ${randomUUID()}`;
      const runId = readDelegateRun(await nativeAction(sessionId, 'subagents.delegate.start', {
        sessionId, crewRowId: allowed.rowId, instructions, ...ownKey, modelSelection: null, permissionMode: 'default', notifyParentOnCompletion: false,
      }, recipient));
      // The parent Session's MCP command also quotes the Run instructions.
      const isRunPrompt = (text: string) => text.includes(instructions) && !text.includes('SESSION_MCP_ACTION_JSON:');
      await waitForFakeClaudeUserText(nativeLog, isRunPrompt, { timeoutMs: turnWaitMs });
      const events = await readFakeClaudeLogEvents(nativeLog);
      const turn = events.find(event => event.type === 'sdk_stdin'
        && typeof event.userText === 'string' && isRunPrompt(event.userText));
      const launch = events.find(event => event.type === 'invocation' && event.invocationId === turn?.invocationId);
      expect.soft(launch?.environmentAttestation, allowed.rowId).toMatchObject({ ANTHROPIC_API_KEY: {
        present: true, sha256: createHash('sha256').update(ownValue).digest('hex'),
      } });
      expect(await outsider.execute('execution.run.get', { sessionId, runId })).toMatchObject({ ok: false });
      const readRun = async () => ExecutionRunGetResponseSchema.parse(succeeded(await recipient.execute('execution.run.get', {
        sessionId, runId, includeStructured: true,
      }), 'execution.run.get'));
      await waitFor(async () => (await readRun()).run.attention?.kind === 'user_action_required',
        { context: 'the branch Run asks its requester', timeoutMs: turnWaitMs });
      const [requestId] = (await readRun()).run.attention?.requestIds ?? [];
      if (!requestId) throw new Error('The branch Run did not publish its question');
      succeeded(await recipient.withPersonActionClient(execute => execute('session.user_action.answer', {
        sessionId, requestId, answers: [{ question: 'path', answer: 'choice-1' }],
      })), 'session.user_action.answer');
      await waitFor(async () => (await readRun()).run.status === 'succeeded',
        { context: 'the branch Run settles after its requester answers', timeoutMs: turnWaitMs });
    }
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
