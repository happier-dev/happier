import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { MachineProcessesActionResultV1Schema, MachineProcessesListResultV1Schema } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { createRunDirs } from '../../src/testkit/runDir';
import { bindSessionMcpAgent, settleReviewedSessionMcpAction } from '../../src/testkit/sessionMcpAgent';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { waitFor } from '../../src/testkit/timing';

type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;

it.skipIf(process.platform === 'win32' || spawnSync('tmux', ['-V']).status !== 0)(
  'an Agent’s approved Stop on a shared Machine ends only the Session its person chose', async ({ signal }) => {
    const testDir = createRunDirs({ runLabel: 'session-mcp-process-stop' }).testDir('shared-machine');
    // Socket paths have a short native limit, so this directory can't live under testDir.
    const tmuxDir = await mkdtemp(join(tmpdir(), 'process-stop-'));
    onTestFinished(async () => {
      const { TMUX: _outer, ...env } = process.env;
      spawnSync('tmux', ['kill-server'], { env: { ...env, TMUX_TMPDIR: tmuxDir } });
      await rm(tmuxDir, { recursive: true, force: true });
    });
    const home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction',
      serverEnv: { HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
        HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } });
    onTestFinished(() => home.stop());
    onTestFinished(installPersonFirstUseAnswerBoundary());
    const custodian = await home.createAccount('custodian', { encryptionMode: 'plain' });
    // On someone else's Machine an Agent can ask its person only when the Session carries their sign-in:
    // a Full share and an Account without encryption. Any other Agent is refused before it can ask.
    const member = await home.createAccount('member', { encryptionMode: 'plain' });
    const provider = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'agent'),
      scenario: 'session-mcp-tool', captureEnvironmentKeys: [], logFullStdin: false });
    const machine = await home.enrollDaemon(custodian, { env: { HAPPIER_CLAUDE_PATH: provider.executablePath,
      HAPPIER_CLAUDE_CONFIG_DIR: provider.configDir } });
    const serverUrl = home.server.baseUrl;
    const custodianId = await fetchAccountId(serverUrl, custodian.auth.token);
    const memberId = await fetchAccountId(serverUrl, member.auth.token);
    await setUsername(serverUrl, custodian.auth.token, 'process_stop_custodian');
    await setUsername(serverUrl, member.auth.token, 'process_stop_member');
    await addFriend(serverUrl, custodian.auth.token, memberId);
    await addFriend(serverUrl, member.auth.token, custodianId);
    expect(await custodian.executeAsPerson('machines.access.grant.set', { ...machine.target,
      principal: { kind: 'account', accountId: memberId }, level: 'admin', accessClass: 'full' }, { signal }))
      .toMatchObject({ ok: true, result: { kind: 'saved' } });

    async function startSession(person: Person, label: string) {
      // A plain Session joins the shared host and has no runner of its own to stop. An isolated terminal gives it one.
      const started = await joinSessionStart(person, machine.target.serverId, await person.executeAsPerson('session.spawn_new', {
        executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        permissionMode: 'default', approvalProfileId: null,
        terminal: { mode: 'tmux', tmux: { sessionName: `stop-${randomUUID().slice(0, 8)}`, isolated: true, tmpDir: tmuxDir } },
        connectedServices: { v: 2, bindingsByServiceId: {} },
      }, { signal }));
      if (!started.ok) throw new Error(`${label} Session refused (${started.errorCode}): ${started.error}`);
      const session = SessionSpawnNewActionResultV1Schema.parse(started.result);
      if (session.type !== 'success') throw new Error(`${label} Session settled as ${JSON.stringify(session)}`);
      return session.sessionId;
    }
    const askingId = await startSession(member, 'Asking');
    const chosenId = await startSession(member, 'Chosen');
    const otherId = await startSession(member, 'Other');
    const custodianSessionId = await startSession(custodian, 'Custodian');

    async function readRoot(person: Person, sessionId: string) {
      const response = await person.executeAsPerson('machines.processes.list', {
        ...machine.target, sessionId, scope: 'happier', view: 'tree',
      }, { signal });
      if (!response.ok) throw new Error(`Process read refused (${response.errorCode})`);
      return MachineProcessesListResultV1Schema.parse(response.result).owners
        .find(row => row.owner.kind === 'session' && row.owner.sessionId === sessionId)?.root;
    }
    async function provenTarget(person: Person, sessionId: string) {
      let root: Awaited<ReturnType<typeof readRoot>>;
      await waitFor(async () => (root = await readRoot(person, sessionId))?.level === 'proven',
        { context: `the runner of ${sessionId} is proven` });
      return { ref: root!.ref, expect: { level: root!.level, owner: { kind: 'session', sessionId } } };
    }
    const asking = await provenTarget(member, askingId);
    const chosen = await provenTarget(member, chosenId);
    const other = await provenTarget(member, otherId);
    const custodianWork = await provenTarget(custodian, custodianSessionId);
    // Each Session needs its own runner here, or one ending could look like another surviving.
    expect(new Set([asking, chosen, other, custodianWork].map(target => target.ref)).size).toBe(4);
    async function expectOthersAlive() {
      expect((await readRoot(member, askingId))?.ref).toBe(asking.ref);
      expect((await readRoot(member, otherId))?.ref).toBe(other.ref);
      expect((await readRoot(custodian, custodianSessionId))?.ref).toBe(custodianWork.ref);
    }

    const execute: Person['executeAsPerson'] = (actionId, input) => member.executeAsPerson(actionId, input, { signal });
    const agent = await bindSessionMcpAgent({ sessionId: askingId, logPath: provider.logPath, executeAsPerson: execute });
    async function askToStop(target: typeof chosen) {
      const asked = await agent.execute('machines.processes.stop', { ...machine.target, targets: [target] });
      if (!asked.ok) throw new Error(`Stop was refused before the person was asked (${asked.errorCode})`);
      expect(ActionApprovalRequestCreatedResultSchema.parse(asked.result).kind).toBe('approval_request_created');
      return asked;
    }
    async function approve(asked: Awaited<ReturnType<typeof askToStop>>) {
      const settled = await settleReviewedSessionMcpAction(asked, {
        serverId: machine.target.serverId, serverHttpBaseUrl: home.actionServerApiUrl, token: member.credentials.token,
        // The receipt is read while the person decides, and this process holds one App connection at a time.
        execute: member.execute, decide: artifactId => execute('approval.request.decide', { artifactId, decision: 'approve' }),
      });
      if (!settled.ok) throw new Error(`Approved Stop failed (${settled.errorCode})`);
      return MachineProcessesActionResultV1Schema.parse(settled.result);
    }

    const asked = await askToStop(chosen);
    expect((await readRoot(member, chosenId))?.ref, 'nothing ends before the person approves').toBe(chosen.ref);
    expect(await approve(asked)).toMatchObject({ status: 'ended', outcomes: [{ ref: chosen.ref, outcome: 'ended' }] });
    expect((await readRoot(member, chosenId))?.ref).not.toBe(chosen.ref);
    await expectOthersAlive();

    // The person's approval doesn't reach the Machine owner's work, and an Agent can't end the runner it asks from.
    expect(await approve(await askToStop(custodianWork))).toMatchObject({ status: 'refused',
      outcomes: [{ ref: custodianWork.ref, outcome: 'refused', reasonCode: 'access_denied' }] });
    expect(await approve(await askToStop(asking))).toMatchObject({ status: 'refused',
      outcomes: [{ ref: asking.ref, outcome: 'refused' }] });
    await expectOthersAlive();
  },
);
