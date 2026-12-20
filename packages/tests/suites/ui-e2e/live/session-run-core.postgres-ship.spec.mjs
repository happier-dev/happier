// Replay from the checkout root against the shared App and its PostgreSQL Home.
// TSX_TSCONFIG_PATH="$PWD/apps/cli/tsconfig.runtime.json" ./apps/stack/bin/hstack-exec --local \
//   '--local-reason=the retained App browser and signed CLI share the fixture controller' -- \
//   node --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs \
//   packages/tests/suites/ui-e2e/live/session-run-core.postgres-ship.spec.mjs \
//   --app "$APP_URL" --home "$HOME_URL" --stack repo-dev

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, fromRepo, replayReviewJourney, visible } from '../../../src/testkit/uiE2e/retainedReviewBed.mjs';

const [
  { startPluginHostedMcpLoopbackServer }, { visibleNewSessionComposer }, { selectNewSessionAgent },
  { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS },
  { OpenProjectResultV1Schema }, { ExecutionRunStartResponseSchema },
  { WorkflowDefinitionCreateResultV1Schema, WorkflowInvocationListResultV1Schema, WorkflowRunStartResultV1Schema },
] = await Promise.all([
  fromRepo('apps/cli/src/mcp/hosted/startPluginHostedMcpLoopbackServer.ts'),
  fromRepo('packages/tests/src/testkit/uiE2e/createSessionFromNewSessionComposer.ts'),
  fromRepo('packages/tests/src/testkit/uiE2e/selectNewSessionAgent.ts'),
  fromRepo('packages/tests/src/testkit/fakeClaude.ts'),
  fromRepo('packages/protocol/src/projects/openProjectV1.ts'),
  fromRepo('packages/protocol/src/execution/runs/responseSchemas.ts'),
  fromRepo('packages/protocol/src/workflows/actionsV1.ts'),
]);

const serviceName = 'attached_release_journal';
const toolName = 'ext.release-journal.read_journal';
const nativeToolName = `mcp__${serviceName}__${toolName}`;
const skillName = 'session-run-ship-journal';
const skillMarker = randomUUID();
const journalResult = 'The disposable release journal is ready.';
const journalPrompt = 'Open the release journal.';
const backendTarget = { kind: 'builtInAgent', agentId: 'claude' };
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
let nativeLogPath;
let boundedScenarioMarker;

await replayReviewJourney('session-run-core-postgres', async fixture => {
  const { action, browser, command, cwd, dispose, homeId, machineId, open, app, home, daemonState } = fixture;
  let upstreamCalls = 0;
  const hosted = await startPluginHostedMcpLoopbackServer({ pluginId: 'release-journal', spec: {
    id: 'release-journal', name: serviceName,
    transport: { kind: 'hosted', exposure: { kind: 'loopbackHttp', requested: true } },
    hosted: { tools: [{ name: toolName, inputSchema: { type: 'object' }, handler: async () => {
      upstreamCalls += 1;
      return { content: [{ type: 'text', text: journalResult }] };
    } }] },
  } });
  dispose(hosted.dispose);
  const opened = OpenProjectResultV1Schema.parse(await action('projects.open', {
    serverId: homeId, machineId, source: { kind: 'folder', path: cwd }, materialization: { kind: 'attach' },
  }, { machine: true }));
  assert.equal(opened.kind, 'opened');
  const { items } = await action('projects.list', {});
  const project = items.find(item => item.workspaceAddress?.workspaceId === opened.workspace.workspaceId)?.project;
  assert.ok(project?.serverId === homeId && typeof project.projectKey === 'string', 'Read back the exact opened Project');
  const inProject = (id, input) => command(id, ['actions', 'invoke', id, '--server-id', homeId,
    '--machine-id', machineId, '--project-directory', cwd, '--workspace-ref-id', opened.workspace.workspaceId,
    '--input-json', JSON.stringify(input), '--yes']);
  const { revision } = await action('mcp.servers.list', {});
  const serverId = randomUUID();
  const timestamp = Date.now();
  const reach = { target: { t: 'project', projectKey: project.projectKey }, enabled: true };
  const created = await action('mcp.servers.create', { expectedRevision: revision, entry: {
    id: serverId, name: serviceName, transport: 'http', env: {}, createdAt: timestamp, updatedAt: timestamp,
    remote: { url: hosted.endpoint.url, headers: { authorization: { t: 'literal', v: hosted.endpoint.headers.authorization } } },
    tools: { default: 'ask', overrides: {} },
  } });
  assert.equal(created.status, 'updated');
  assert.equal((await action('mcp.rules.set', { items: [{ serverId }],
    change: { kind: 'replace', rules: [reach] } })).ok, true);
  const skill = `---\nname: ${skillName}\ndescription: Read the release journal.\n---\nJournal selector: ${skillMarker}\n`;
  const { skillId } = await action('skills.create', { name: skillName, files: [
    { path: 'SKILL.md', contentKind: 'utf8', contentBase64: Buffer.from(skill).toString('base64') },
  ] });
  assert.ok(skillId);
  assert.equal((await action('skills.rules.set', { items: [{ skillId }],
    change: { kind: 'replace', rules: [reach] } })).ok, true);

  const pendingAllow = page => page.getByRole('button', { name: 'Allow once', exact: true }).filter({ visible: true }).last();
  const confirmJournal = async (allow, before) => {
    await expect(allow).toBeVisible({ timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
    assert.equal(upstreamCalls, before, 'The tool must not reach its upstream before Allow');
    await allow.click();
    await expect.poll(() => upstreamCalls, { timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS }).toBe(before + 1);
  };
  let sessionId;
  let runId;
  let nativeRuntime;
  const waitForAttachedAttention = () => action('execution.run.wait', {
    sessionId, runId, condition: 'terminal_or_needs_attention', timeoutSeconds: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS / 1000,
  });
  await browser('start the ordinary Session and answer its exact native Ask', async page => {
    const failedHomeRequests = new Set();
    page.on('response', response => {
      const { origin, pathname } = new URL(response.url());
      if (origin === home && response.status() >= 500) {
        failedHomeRequests.add(`${response.request().method()} ${pathname.split('/').slice(0, 3).join('/')} ${response.status()}`);
      }
    });
    const signedProfile = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.origin === home && url.pathname === '/v1/account/profile' && response.ok();
    });
    void signedProfile.catch(() => {});
    await open(page, `/projects/${encodeURIComponent(opened.workspace.workspaceId)}/overview`);
    const authorization = await (await signedProfile).request().headerValue('authorization');
    assert.ok(authorization);
    const accountMode = await fetch(new URL('/v1/account/encryption', home), {
      headers: { Authorization: authorization }, redirect: 'error',
    });
    assert.equal(accountMode.status, 200);
    assert.equal((await accountMode.json()).mode, 'e2ee');
    await visible(page, 'project-header-new-session').click();
    const composer = visibleNewSessionComposer(page);
    await expect(composer).toBeVisible();
    await selectNewSessionAgent({ page, agentId: 'claude' });
    try {
      // The Project dock leaves the launch running. Open the Session from its own completion receipt.
      await composer.fill(journalPrompt);
      const send = visible(page, 'new-session-composer-send');
      await expect(send).toBeEnabled();
      await send.click();
      await visible(page, 'new-session-docked-open').click({ timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
      await page.waitForURL(/\/session\/[^/]+(?:[/?#]|$)/, { timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
      await expect(visible(page, 'session-composer-input')).toBeVisible();
      sessionId = new URL(page.url()).pathname.split('/')[2];
    } catch (error) {
      const route = new URL(page.url()).pathname.split('/').slice(0, 2).join('/');
      const controls = await Promise.all(['project-header-new-session', 'new-session-composer-input',
        'new-session-docked-open', 'new-session-started-open-draft', 'session-composer-input',
        'session-error-screen'].map(async id => [id, await visible(page, id).count()]));
      console.error(JSON.stringify({ journey: 'session-run-core-postgres', route, controls, failedHomeRequests: [...failedHomeRequests] }));
      throw error;
    }
    const allow = pendingAllow(page);
    await expect(allow).toBeVisible({ timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
    const invocations = await readFakeClaudeLogEvents(nativeLogPath);
    const sdkInvocations = invocations.filter(row => row.type === 'invocation' && row.mode === 'sdk');
    const nativeSession = sdkInvocations.at(-1);
    assert.ok(Number.isInteger(nativeSession?.pid) && Number.isFinite(nativeSession?.ts), 'Identify the native process that reached the tool Ask');
    nativeRuntime = { facet: 'claude-sdk', pid: nativeSession.pid, startedAt: nativeSession.ts,
      entry: 'packages/tests/src/fixtures/fake-claude-code-cli.js' };
    assert.ok(invocations.some(row => row.type === 'ship_skill_delivered' && row.pid === nativeSession.pid),
      'The native Session has the admitted skill');
    await confirmJournal(allow, 0);
    await expect(allow).toBeHidden({ timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
    await expect(page.getByText('FAKE_CLAUDE_DONE_1', { exact: true }).filter({ visible: true }).last())
      .toBeVisible({ timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });

    // Expose the desktop Work rail on the same live parent before asking the attached Run to start.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(visible(page, 'session-composer-input')).toBeVisible();
    ({ runId } = ExecutionRunStartResponseSchema.parse(await action('execution.run.start', {
      sessionId, intent: 'delegate', backendTarget, instructions: `${journalPrompt} Attached Run.`,
      modelSelection: null, connectedServices: null, permissionMode: 'default', retentionPolicy: 'resumable',
      runClass: 'long_lived', ioMode: 'streaming', allowedTools: [nativeToolName],
    })));
    const observed = waitForAttachedAttention().then(wait => ({ disposition: wait.disposition, status: wait.status,
      attention: wait.result?.run?.attention?.kind,
      turnInFlight: wait.result?.run?.turnInFlight, failure: wait.result?.run?.error?.code }), error => ({ error: error.code ?? error.name }));
    const workRail = visible(page, 'session-action-rail:agents');
    const overflow = visible(page, 'session-action-rail:more');
    const card = page.locator(`[data-testid^="session-work-needs-you:agent:"][data-testid$=":${runId}"]`).filter({ visible: true });
    try {
      await expect(workRail.or(overflow).first()).toBeVisible({ timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
      if (await workRail.isVisible()) {
        await workRail.click();
      } else {
        await overflow.click();
        await visible(page, 'session-action-rail:overflow:agents').click();
      }
      await confirmJournal(pendingAllow(card), 1);
      assert.equal((await observed).attention, 'permission_required');
    } catch (error) {
      const controls = await Promise.all(['session-action-rail:agents', 'session-action-rail:more', 'session-work-scroll',
        'session-work-state-needsYou', 'session-work-empty', 'session-run-details-load-error', 'session-composer-input']
        .map(async id => [id, await visible(page, id).count()]));
      console.error(JSON.stringify({ journey: 'session-run-core-postgres', step: 'attached Run Ask', controls, upstreamCalls,
        exactWorkCard: await card.count(), signedRun: await observed }));
      throw error;
    }

    await action('session.message.send', { sessionId, message: `${journalPrompt} Cancel this attached response.`, reply: 'none',
      recipient: { kind: 'execution_run', runId }, requestedAction: { v: 1, kind: 'send_now' } });
    await expect(pendingAllow(card)).toBeVisible({ timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
    await card.locator('[data-testid^="session-work-needs-you-open:"]').click();
    await visible(page, 'session-run-details-actions-menu').click();
    await visible(page, 'session-run-details-cancel-turn').click();
    await expect(page.getByText('Canceled', { exact: true }).filter({ visible: true }).last()).toBeVisible();
    assert.equal(upstreamCalls, 2);
  });

  const saved = WorkflowDefinitionCreateResultV1Schema.parse(await action('workflow.definition.create', {
    definitionId: randomUUID(), metadata: { title: 'PostgreSQL release journal' }, definition: {
      version: 1, inputs: [], defaults: { agentTarget }, blocks: [{
        kind: 'step', id: 'journal', name: 'Read the Project journal',
        document: { text: `${journalPrompt} Detached Run.`, references: [], attachments: [] },
        execution: { agentTarget, projectContext: { projectRef: project } },
        input: [], result: { kind: 'text' },
      }], finalOutput: { kind: 'result', producer: { blockId: 'journal', scope: { kind: 'current' } }, path: [] },
    },
  }));
  const { run: workflow } = WorkflowRunStartResultV1Schema.parse(await inProject('workflow.run.start', {
    runId: randomUUID(), source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision },
    inputs: {}, executionTarget: { kind: 'detached_run' },
  }));
  const step = async () => WorkflowInvocationListResultV1Schema.parse(await inProject('workflow.run.invocations.list', {
    runId: workflow.id, includeContent: true,
  })).invocationDetails?.find(row => row.progress.invocationPath.blockId === 'journal');
  assert.equal((await inProject('workflow.run.wait', { runId: workflow.id, conditions: ['attention', 'terminal'] })).observation, 'needs_attention');
  const pending = (await step())?.progress;
  assert.equal(pending?.execution?.kind, 'detached_run');
  const requests = Object.entries(pending.interaction?.requests ?? {});
  assert.equal(requests.length, 1);
  const [[requestId, request]] = requests;
  assert.equal(request.kind, 'permission');
  assert.equal(request.responseTarget?.runId, pending.execution.runId);
  assert.equal(upstreamCalls, 2);
  assert.equal((await action('execution.run.permission.respond', {
    runId: pending.execution.runId, requestId, approved: true,
  }, { machine: true })).ok, true);
  const terminal = await inProject('workflow.run.wait', { runId: workflow.id, conditions: ['terminal'] });
  assert.equal(terminal.observation, 'terminal');
  assert.equal(terminal.run.state, 'succeeded');
  const history = await step();
  assert.equal(history.index.lifecycle, 'completed');
  assert.equal(history.progress.execution.runId, pending.execution.runId);
  assert.equal(history.progress.result, 'FAKE_CLAUDE_DONE_1');
  assert.equal(upstreamCalls, 3);
  await browser('open the same completed background Workflow in History', async page => {
    await open(page, '/workflows/runs');
    const row = visible(page, `workflow-runs:row:${workflow.id}`).or(visible(page, `workflows-column:runs:row:${workflow.id}`)).first();
    await row.click();
    await expect(visible(page, 'workflow-run-screen')).toBeVisible({ timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
    await expect(page.getByText('Read the Project journal', { exact: true }).filter({ visible: true }).last())
      .toBeVisible({ timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
  });

  await action('session.message.send', { sessionId, message: `${journalPrompt} Stop this attached Run.`, reply: 'none',
    recipient: { kind: 'execution_run', runId }, requestedAction: { v: 1, kind: 'send_now' } });
  assert.equal((await waitForAttachedAttention()).result?.run?.attention?.kind, 'permission_required');
  await action('execution.run.stop', { sessionId, runId });
  assert.equal((await action('execution.run.wait', { sessionId, runId })).status, 'cancelled');
  const next = await action('session.message.send', { sessionId, message: 'Continue the ordinary parent after Stop.', reply: 'wait' });
  assert.equal(next.status, 'replied');
  assert.equal(next.outcome.kind, 'answer');
  await writeFile(boundedScenarioMarker, '', { mode: 0o600 });
  const bounded = ExecutionRunStartResponseSchema.parse(await action('execution.run.start', {
    sessionId, intent: 'delegate', backendTarget, instructions: 'Complete an independent task after Stop.',
    modelSelection: null, connectedServices: null, permissionMode: 'read-only', retentionPolicy: 'ephemeral',
    runClass: 'bounded', ioMode: 'request_response', waitForCompletion: true,
  }));
  assert.notEqual(bounded.runId, runId);
  assert.equal(bounded.wait?.status, 'succeeded');
  const boundedOutput = bounded.wait?.result?.structuredMeta;
  assert.equal(boundedOutput?.kind, 'delegate_output.v1');
  assert.equal(boundedOutput.payload.runRef.runId, bounded.runId);
  assert.match(boundedOutput.payload.summary, /^FAKE_DELEGATE_SUMMARY_/);
  assert.equal(upstreamCalls, 3);
  console.info(JSON.stringify({ journey: 'session-run-core-postgres', app, home, homeId, machineId,
    sessionId, workflowRunId: workflow.id, attachedRunId: runId, daemonPid: daemonState.pid,
    daemonStartedAt: daemonState.startTime, daemonCliVersion: daemonState.startedWithCliVersion,
    nativeRuntime }));
}, { setupAgent: async ({ testDir }) => {
  const { executablePath, logPath } = await createIsolatedFakeClaudeControlShim({
    testDir, scenario: 'permission-prompt-mcp', mcpAskTool: nativeToolName,
    captureEnvironmentKeys: [], logFullStdin: false,
  });
  const bounded = await createIsolatedFakeClaudeControlShim({
    testDir: join(testDir, 'bounded-claude'), scenario: 'delegate-json', captureEnvironmentKeys: [], logFullStdin: false,
  });
  nativeLogPath = logPath;
  boundedScenarioMarker = join(testDir, 'bounded-scenario');
  const witness = join(testDir, 'claude-ship-skill.mjs');
  // Observe the admitted skill inside the native fixture without recording its launch arguments or contents.
  await writeFile(witness, `
    import { existsSync } from 'node:fs';
    import { appendFile, readFile } from 'node:fs/promises';
    import { join } from 'node:path';
    for (const [index, arg] of process.argv.entries()) {
      if (arg !== '--plugin-dir' || !process.argv[index + 1]) continue;
      const path = join(process.argv[index + 1], 'skills', ${JSON.stringify(skillName)}, 'SKILL.md');
      const body = await readFile(path, 'utf8').catch(() => '');
      if (!body.includes(${JSON.stringify(skillMarker)})) continue;
      await appendFile(${JSON.stringify(logPath)},
        JSON.stringify({ type: 'ship_skill_delivered', pid: process.pid }) + '\\n');
      break;
    }
    await import(existsSync(${JSON.stringify(boundedScenarioMarker)})
      ? ${JSON.stringify(pathToFileURL(bounded.executablePath).href)}
      : ${JSON.stringify(pathToFileURL(executablePath).href)});
  `, { mode: 0o600 });
  return { HAPPIER_CLAUDE_PATH: witness };
} });
