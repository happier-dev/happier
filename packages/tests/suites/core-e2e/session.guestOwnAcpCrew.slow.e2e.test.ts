// @happier-test-required-tools docker

import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, onTestFinished } from 'vitest';

import {
  EXECUTION_RUN_GET_ACTION_ID_V1,
  EXECUTION_RUN_WAIT_ACTION_ID_V1,
  SESSION_SPAWN_NEW_ACTION_ID_V1,
  SESSION_STOP_ACTION_ID_V1,
  SUBAGENTS_DELEGATE_START_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { prepareActionCompletionV1 } from '@happier-dev/protocol/actions/actionCompletion';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { SHARED_SAVED_SECRET_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionIdsV1';
import { SharedSavedSecretMutationOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ExecutionRunGetResponseSchema, ExecutionRunWaitResultSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { PROFILE_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/profiles/profileActionIdsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { CREW_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/sessions/crews/crewActionIdsV1';
import { CrewActionOutputSchemasV1 } from '@happier-dev/protocol/sessions/crews/crewActionsV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';

import { prepareSavedSecretResourceCreateForOperation } from '../../../../apps/cli/src/settings/secrets/hydrateSavedSecretCatalog';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { bindSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { fetchAccountId } from '../../src/testkit/socialFriends';
import { waitForApi } from '../../src/testkit/timing';

function succeeded(settled: ActionExecuteResult, step: string): unknown {
  if (!settled.ok) throw new Error(`${step} refused: ${settled.errorCode} (${settled.failureCause?.phase ?? 'no phase'})`);
  return settled.result;
}

it("runs an encrypted guest's Crew with their own Agents and saved secret on a shared computer, then resumes the lead", async () => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`guest-crew-own-acp-${randomUUID()}`);
  const database = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  onTestFinished(() => database.stop());
  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'postgres', personActionSurface: 'coreAction',
    serverEnv: { DATABASE_URL: database.homeDatabaseUrl, HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee' },
  });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('owner');
  const guest = await fixture.createAccount('guest');
  expect([owner.accountEncryptionMode, guest.accountEncryptionMode]).toEqual(['e2ee', 'e2ee']);
  await fixture.claimHomeOwner(owner);
  const accountId = (person: typeof guest) => fetchAccountId(fixture.server.baseUrl, person.credentials.token);
  const team = TeamCreationResultV1Schema.parse(succeeded(await owner.executeAsPerson('teams.create', {
    v: 1, name: 'Crew collaborators', initialOwnerAccountId: await accountId(owner), requestKey: randomUUID(),
  }), 'create the Team'));
  const guestId = await accountId(guest);
  succeeded(await owner.executeAsPerson('teams.members.add', {
    v: 1, teamId: team.id, accountId: guestId, role: 'member', historyAccess: 'all_existing',
  }), 'add the guest');
  const machine = await fixture.enrollDaemon(owner);
  expect(succeeded(await owner.executeAsPerson('machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'full', principal: { kind: 'account', accountId: guestId },
  }), 'share the computer')).toMatchObject({ kind: 'saved' });
  succeeded(await owner.executeAsPerson('machines.access.prepareKeys', machine.target), 'prepare the Machine access keys');

  const targetFor = (definitionId: string) => ({
    kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId,
  }) as const;
  const agentTarget = targetFor('crew-own-acp');
  const secondTarget = targetFor('crew-own-acp-second');
  const secretTarget = targetFor('crew-own-acp-secret');
  const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
  const stub = fileURLToPath(new URL('../../fixtures/acp-stub-provider/acp-stub-provider.mjs', import.meta.url));
  const commandLog = (label: string) => join(testDir, `${label}-acp.jsonl`);
  const backend = (target: ReturnType<typeof targetFor>, label: string, credential?: { ref: string; fingerprint: string }) => ({
    backend: {
      id: target.definitionId, name: target.definitionId, title: `${label} ACP fixture`,
      launch: { kind: 'command', command: process.execPath, args: [stub, '--session-commands', commandLog(label), '10', '5'] },
      capabilities: { supportsLoadSession: true },
      env: {
        HAPPIER_E2E_ACP_STUB_COMMAND_LABEL: { t: 'literal', v: label },
        ...(credential ? {
          HAPPIER_E2E_ACP_STUB_SECRET: { t: 'savedSecret', secretId: credential.ref },
          HAPPIER_E2E_ACP_STUB_SECRET_FINGERPRINT: { t: 'literal', v: credential.fingerprint },
        } : {}),
      },
    },
  });
  succeeded(await owner.executeAsPerson('agents.acp.backends.upsert', backend(agentTarget, 'owner')), 'save the owner’s Agent with the same id');

  await guest.withPersonActionClient(async (execute, compose, openSession) => {
    succeeded(await execute('agents.acp.backends.upsert', backend(agentTarget, 'guest')), 'save the guest’s Agent');
    succeeded(await execute('agents.acp.backends.upsert', backend(secondTarget, 'guest-second')), 'save the guest’s second Agent');
    const resourceId = randomUUID();
    const value = randomUUID();
    const savedSecretInput = await prepareSavedSecretResourceCreateForOperation({
      credentials: guest.credentials, accountId: guestId, accountMode: guest.accountEncryptionMode,
      resourceId, displayName: 'Crew fixture credential', kind: 'token', value,
      serverHttpBaseUrl: fixture.server.baseUrl,
    });
    SharedSavedSecretMutationOutputV1Schema.parse(succeeded(
      await execute(SHARED_SAVED_SECRET_CREATE_ACTION_ID_V1, savedSecretInput), 'save the guest’s secret'));
    succeeded(await execute('agents.acp.backends.upsert', backend(secretTarget, 'guest-secret', {
      ref: formatSharedSavedSecretRefV1(resourceId), fingerprint: createHash('sha256').update(value).digest('hex'),
    })), 'save the guest’s Agent that needs the secret');
    const now = Date.now();
    const profile = LaunchProfileV2Schema.parse({
      v: SESSION_PRESET_BODY_VERSION, id: randomUUID(), name: 'Builder Preset',
      preferredAgentTargetKey: agentTargetKey, createdAt: now, updatedAt: now,
      extraEnvironmentVariables: [{ name: 'HAPPIER_E2E_ACP_STUB_COMMAND_PRESET', value: 'builder-preset' }],
    });
    succeeded(await execute(PROFILE_CREATE_ACTION_ID_V1, { profile, expectedRevision: 'absent' }), 'save the guest’s Preset');
    const ownSetup = (target: ReturnType<typeof targetFor>) => ({
      kind: 'custom', setup: { preferredAgentTargetKey: buildBackendTargetKeyV2(target) },
    });
    const crew = {
      name: 'Guest ACP Crew',
      lead: { rowId: 'lead', as: 'session', roleId: 'builder', label: 'Lead', job: 'Coordinate the checks.', setup: ownSetup(agentTarget) },
      members: [
        { rowId: 'builder', as: 'session', roleId: 'builder', job: 'Prepare the checks.',
          setup: { kind: 'preset', presetId: profile.id, presetName: profile.name } },
        { rowId: 'assistant', as: 'session', roleId: 'assistant', job: 'Summarize the checks.', setup: ownSetup(agentTarget) },
        { rowId: 'second', as: 'session', roleId: 'assistant', job: 'Run the independent check.', setup: ownSetup(secondTarget) },
        { rowId: 'secret', as: 'session', roleId: 'assistant', job: 'Run the credential check.', setup: ownSetup(secretTarget) },
      ],
    };
    const { crewId } = CrewActionOutputSchemasV1[CREW_CREATE_ACTION_ID_V1].parse(succeeded(
      await execute(CREW_CREATE_ACTION_ID_V1, { crew }), 'save the guest’s Crew'));
    const started = await joinSessionStart({ executeAsPerson: execute }, fixture.serverId, await execute(SESSION_SPAWN_NEW_ACTION_ID_V1, {
      crewId, executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
      agentTarget, permissionMode: 'default', approvalProfileId: null,
      connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
    }));
    const birth = SessionSpawnNewActionResultV1Schema.parse(succeeded(started, 'start the lead'));
    if (birth.type !== 'success') throw new Error(`The lead could not start: ${JSON.stringify(birth)}`);
    const { sessionId } = birth;
    const leadAnswer = 'ACP_STUB_COMMAND_DONE guest';
    const page = await openSession(sessionId);
    onTestFinished(() => page.close());
    const deliver = async (message: string) => {
      const sent = await compose(sessionId, message);
      if (sent.type !== 'success' || sent.wakeFailureReceipt) {
        const cause = sent.wakeFailureReceipt?.code ?? sent.errorCode ?? sent.type;
        throw new Error(`The App could not send to the lead: ${cause} (${sent.failureCause?.phase ?? sent.wake.state})`);
      }
    };
    const sayAndConfirm = async (message: string, context: string) => {
      const tag = randomUUID();
      await deliver(`${message} ACP_STUB_REPLY_TAG=${tag}`);
      await waitForApi(async () => {
        await page.status();
        return page.text().includes(`${leadAnswer} ${tag}`);
      }, { context, timeoutMs: 90_000 });
    };
    await sayAndConfirm('Confirm the Crew is ready.', 'the lead answers before it delegates');

    succeeded(await execute('agents.acp.backends.upsert', backend(agentTarget, 'guest-edited')), 'edit the guest’s Agent after the lead starts');

    const lead = await bindSessionMcpAgent({ sessionId, executeAsPerson: execute, logPath: commandLog('guest'), alreadyWarmed: true });
    const actionId = SUBAGENTS_DELEGATE_START_ACTION_ID_V1;
    const plainDelegate = { label: 'Plain delegate', target: { backendTargetKeys: [agentTargetKey] }, answer: leadAnswer };
    const secretDelegate = { label: 'Guest Agent with a saved secret', target: { crewRowId: 'secret', childSelection: 'agentDefault' },
      answer: 'ACP_STUB_COMMAND_DONE guest-secret secret-verified' };
    const delegated = [
      { label: 'Builder with Preset', target: { crewRowId: 'builder' }, answer: `${leadAnswer} builder-preset` },
      { label: 'Assistant without a Preset', target: { crewRowId: 'assistant' }, answer: leadAnswer },
      plainDelegate,
      { label: 'Different guest Agent', target: { crewRowId: 'second', childSelection: 'agentDefault' },
        answer: 'ACP_STUB_COMMAND_DONE guest-second' },
      secretDelegate,
    ];
    const expectDelegation = async ({ label, target, answer }: (typeof delegated)[number]) => {
      const admitted = prepareActionCompletionV1(getActionSpec(actionId).completion, await lead.execute(actionId, {
        sessionId, ...target, instructions: `Report the outcome for ${label}.`, notifyParentOnCompletion: false,
      }, deliver));
      if (admitted.kind !== 'awaiting') {
        const failure = admitted.kind === 'failed' ? `: ${admitted.errorCode} (${admitted.failureCause?.phase ?? 'no phase'})` : '';
        expect.soft(admitted.kind, `${label} was not admitted${failure}`).toBe('awaiting');
        return;
      }
      const runId = admitted.state.awaitedRuns?.[0]?.runId;
      if (!runId) throw new Error(`${label} did not retain a Run`);
      const wait = ExecutionRunWaitResultSchema.parse(succeeded(await execute(EXECUTION_RUN_WAIT_ACTION_ID_V1, {
        sessionId, runId, condition: 'terminal', timeoutSeconds: 60,
      }), `wait for ${label}`));
      const runError = wait.ok && 'result' in wait ? wait.result.run.error?.code : undefined;
      const status = wait.ok ? wait.status : wait.code;
      expect.soft(status, `${label} did not finish${runError ? `: ${runError}` : ''}`).toBe('succeeded');
      if (!wait.ok || wait.status !== 'succeeded') return;
      const run = ExecutionRunGetResponseSchema.parse(succeeded(await execute(EXECUTION_RUN_GET_ACTION_ID_V1, {
        sessionId, runId, includeStructured: true,
      }), `read ${label}’s result`));
      expect.soft(run.structuredMeta, label).toMatchObject({
        kind: 'delegate_output.v1', payload: { summary: answer },
      });
    };
    for (const delegation of delegated) await expectDelegation(delegation);

    succeeded(await execute(SESSION_STOP_ACTION_ID_V1, { sessionId }), 'stop the lead');
    await waitForApi(async () => !(await fetchSessionV2(fixture.server.baseUrl, guest.credentials.token, sessionId)).active,
      { context: 'the lead is stopped', timeoutMs: 90_000 });
    await sayAndConfirm('Continue the Crew checks.', 'the resumed lead answers using its original Agent');
    await expectDelegation({ ...plainDelegate, label: 'Plain delegate after Stop and Send' });
    await expectDelegation({ ...secretDelegate, label: 'Guest Agent with a saved secret after Stop and Send' });
  });
}, 900_000);
