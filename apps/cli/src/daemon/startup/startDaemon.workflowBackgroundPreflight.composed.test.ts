import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, ApprovalProfileArtifactV1Schema, buildApprovalProfileArtifactHeaderV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { WorkflowInvocationListResultV1Schema, WorkflowRunStartRequestV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { startInstalledDaemonFixture } from '@/daemon/testkit/installedDaemon.composed.testkit';
import { createFirstConversationAgentFixture } from '@/daemon/testkit/firstConversationAgent.testkit';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { deleteQualifiedConnectedAccountCredentialV4, mutateQualifiedConnectedAccountCredentialV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { readRetainedExecutionRunRecord, retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { roleInstructionsFromTextV1, type RoleInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import * as processIdentity from '@/daemon/processIdentity';

let f: Awaited<ReturnType<typeof startInstalledDaemonFixture>>;
let stopDaemon: (() => Promise<void>) | undefined;
beforeAll(async () => {
  const agent = createFirstConversationAgentFixture('WORKFLOW_BACKGROUND_INPUT', {
    nativeSession: { providerSessionId: 'workflow-connected-conversation' },
  });
  const plugin = {
    manifest: createPluginManifestV2Fixture({ ...agent.manifest,
      hostAccess: { ...agent.manifest.hostAccess, required: [...(agent.manifest.hostAccess?.required ?? []), {
        id: 'provider-token', capability: 'environment', reason: 'Materialize the selected requester credential',
        scope: { keys: ['WORKFLOW_PROVIDER_TOKEN'] },
      }] },
      contributes: { ...agent.manifest.contributes,
        agents: agent.manifest.contributes.agents?.map(definition => ({ ...definition,
          connectedAccounts: [{ purpose: 'primary', service: 'upstream', required: false, materializationKinds: ['environment'] }],
        })),
        connectedAccountDescriptors: [{ id: 'upstream', title: 'Workflow provider', authentication: {
          defaultModeId: 'token', modes: [{ id: 'token', kind: 'manual', outcomeReconciliation: 'none',
            fields: [{ id: 'token', title: 'Token', schema: { type: 'string', minLength: 1 }, secret: true }] }],
        } }],
      },
    }),
    files: { ...agent.files,
      'agent.mjs': `import { appendFile } from 'node:fs/promises'; import { join } from 'node:path';
`
        + agent.files['agent.mjs'].replace('async function openRun(request, { services }) {', `
        async function openRun(request, { services }) {
          await appendFile(join(request.cwd, '.native-run-opens'), 'open');`)
        .replace('return new TextDecoder().decode(result.stdout);', `
        const count = marker => text.split(marker).length - 1;
        return new TextDecoder().decode(result.stdout) + JSON.stringify({
          roleBlocks: count('<happier_role '), inline: count('Use the project conventions.'),
          requesterDocument: count('Requester project guide.'), installedDocument: count('Installed Account guide.'),
          diff: count('"diff"'), taskInput: count('Task input (strict JSON)'),
        });`),
      'agent-daemon.mjs': agent.files['daemon.mjs']
        .replace("sessionRunnerFactory:", "connectedAccountLaunch: { environmentUses: [{ purpose: 'primary', environmentKey: 'WORKFLOW_PROVIDER_TOKEN' }] }, sessionRunnerFactory:"),
      'daemon.mjs': `import { activate as activateAgent } from './agent-daemon.mjs';
      export function activate(api) { activateAgent(api); api.connectedAccounts.register('upstream', {
        authentication: { modes: { token: { kind: 'manual', async complete() { return { status: 'connected' }; } } } },
        async status() { return { status: 'connected', scopes: [] }; },
        async refresh() { return { status: 'connected', scopes: [] }; },
        async revoke() { return { status: 'remoteUnsupported' }; },
        async materialize(request, context) {
          if (request.kind !== 'environment' || await context.credentials.get('token') !== 'guest-provider-only') throw new Error('Wrong requester provider credential');
          return { kind: 'environment', env: { WORKFLOW_PROVIDER_TOKEN: 'guest-provider-only' } };
        },
      }); }`,
    },
  };
  // The Home fixture seeds the legacy minimal stored Machine metadata before
  // the installed daemon reconnects; no setup-desired projection is required.
  f = await startInstalledDaemonFixture({
    plugins: [plugin],
    registerCleanup: cleanup => { stopDaemon = cleanup; },
  });
}, 240_000);

it.each(['retained', 'revoked', 'replaced_process'] as const)('generates a replacement reviewed background result with the owner plain Account saved binding (%s)', async binding => {
  const ref = { service: { pluginId: 'acme.project-launch', localId: 'upstream' }, accountId: `owner-provider-${binding}` };
  const credential = await mutateQualifiedConnectedAccountCredentialV4({ token: f.home.token, mutation: {
    ref,
    authenticationModeId: 'token', expectedCredentialRevision: null, metadata: { scopes: [] },
    content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
      payload: { v: 1, values: { token: 'guest-provider-only' } }, randomBytes: size => new Uint8Array(size) }),
  } });
  const context = { surface: 'rpc' as const, authority: 'present_user' as const, serverId: f.serverId,
    externalActionTarget: { kind: 'machine' as const, machineId: f.machineId,
      project: { machineId: f.machineId, directory: f.directory } } };
  const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'acme.project-launch', localId: 'agent' } };
  const runId = randomUUID();
  const executor = f.createActionExecutor();
  const started = await executor.execute('workflow.run.start', { runId, executionTarget: { kind: 'session' },
    source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: { agentTarget,
      connectedServices: { v: 2, bindingsByServiceId: {
        'acme.project-launch/upstream': { source: 'connected', selection: 'profile', profileId: ref.accountId },
      } }, conversation: { kind: 'fresh' } },
      roles: [{ roleId: 'builder', name: 'Builder', instructions: [],
        engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) },
        runsAs: { kind: 'background_run', intent: 'task' } }],
      blocks: [{ kind: 'step', id: 'background', pauseForReview: true,
        document: { text: 'WORKFLOW_BACKGROUND_INPUT', references: [], attachments: [] }, input: [],
        execution: { roleId: 'builder' }, result: { kind: 'text' } }],
    } } }, context);
  expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
  const firstWait = await executor.execute('workflow.run.wait', { runId, timeoutSeconds: 60 }, context);
  expect(firstWait, JSON.stringify(firstWait)).toMatchObject({ ok: true, result: { observation: 'needs_attention' } });
  const listed = await executor.execute('workflow.run.invocations.list', { runId, includeContent: true }, context);
  if (!listed.ok) throw new Error(JSON.stringify(listed));
  const first = WorkflowInvocationListResultV1Schema.parse(listed.result).invocationDetails
    ?.find(detail => detail.progress.invocationPath.blockId === 'background');
  expect(first?.progress.result).toEqual(expect.stringContaining('git version '));
  expect(first?.index.lifecycle, JSON.stringify(first?.progress)).toBe('waiting_for_review');
  if (!first || first.progress.execution?.kind !== 'detached_run') throw new Error('Missing first reviewed detached result');
  const detachedRunId = first.progress.execution.runId;
  // The Workflow can report review readiness while the Run host persists its checkpoint.
  await vi.waitFor(async () => {
    expect((await readRetainedExecutionRunRecord(detachedRunId))?.state.resumeHandle)
      .toMatchObject({ providerSessionId: 'workflow-connected-conversation' });
  }, { timeout: 60_000 });
  if (binding === 'revoked') {
    await deleteQualifiedConnectedAccountCredentialV4({ token: f.home.token, deletion: {
      ref, expectedCredentialRevision: credential.credentialRevision, cleanupGroupReferences: false,
    } });
  }
  if (binding === 'replaced_process') {
    // Retire the installed native controller through the public Run owner,
    // leaving its real resumable checkpoint as a later daemon would find it.
    const stopped = await executor.execute('execution.run.stop', { sessionId: null, runId: detachedRunId }, context);
    expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true });
    await vi.waitFor(async () => {
      const initial = await readRetainedExecutionRunRecord(detachedRunId);
      expect(initial?.state.status).toBe('cancelled');
    }, { timeout: 60_000 });
    const readStartTime = processIdentity.readCurrentProcessStartTimeMs;
    // Persist the departed generation through the real retained-state writer.
    // Restore the OS boundary before resume so later writes see the real host.
    const boundary = vi.spyOn(processIdentity, 'readCurrentProcessStartTimeMs').mockImplementation(async () => {
      const startTime = await readStartTime();
      return startTime === undefined ? undefined : startTime + 60_000;
    });
    try {
      const retained = await readRetainedExecutionRunRecord(detachedRunId);
      if (!retained) throw new Error('Missing retained conversation after Stop');
      await retainExecutionRunState(retained.state);
    } finally {
      boundary.mockRestore();
    }
    const departed = await readRetainedExecutionRunRecord(detachedRunId);
    const current = await readStartTime();
    expect(departed?.ownerProcessStartTimeMs).toBeDefined();
    expect(departed?.ownerProcessStartTimeMs).not.toBe(current);
  }
  const generated = await executor.execute('workflow.run.invocations.complete_review', {
    runId, invocation: { recordId: first.index.id }, expectedContentRevision: first.index.contentRevision, mode: 'generate',
  }, context);
  expect(generated, JSON.stringify(generated)).toMatchObject({ ok: true, result: { disposition: 'generation_requested' } });
  // Run attention can still describe the superseded review while generation
  // is claimed; observe the replacement invocation itself before judging it.
  const replacement = await vi.waitFor(async () => {
    const listed = await executor.execute('workflow.run.invocations.list', { runId, includeContent: true }, context);
    if (!listed.ok) throw new Error(JSON.stringify(listed));
    const detail = WorkflowInvocationListResultV1Schema.parse(listed.result).invocationDetails
      ?.find(detail => detail.progress.invocationPath.blockId === 'background' && detail.index.attempt === '1');
    expect(['completed', 'waiting_for_review'], JSON.stringify(detail?.progress)).toContain(detail?.index.lifecycle);
    return detail!;
  }, { timeout: 60_000 });
  const retained = await readRetainedExecutionRunRecord(detachedRunId);
  if (binding === 'revoked') {
    expect(replacement?.progress).toMatchObject({
      reason: { code: 'execution_run_connected_service_generation_refresh_required' },
      recovery: { conversation: 'same_conversation' },
    });
    expect(replacement?.progress.result).toBeUndefined();
    expect(retained?.state.resumeHandle).toMatchObject({ providerSessionId: 'workflow-connected-conversation' });
    return;
  }
  expect(replacement.index.lifecycle, JSON.stringify({ reason: replacement.progress.reason, error: retained?.state.error })).toBe('completed');
  expect(replacement?.progress.result, JSON.stringify({ reason: replacement?.progress.reason, error: retained?.state.error }))
    .toEqual(expect.stringContaining('git version '));
  expect(replacement?.progress.execution).toMatchObject({ kind: 'detached_run', runId: detachedRunId });
  const completed = await executor.execute('workflow.run.wait', { runId, timeoutSeconds: 60 }, context);
  expect(completed, JSON.stringify(completed)).toMatchObject({ ok: true, result: { run: { state: 'succeeded' } } });
}, 120_000);
afterAll(async () => { await stopDaemon?.(); }, 120_000);

it('claims an owner timer Workflow and reads its required Role document once', async () => {
  const [{ startAutomationScheduleWorker }, { db }] = await Promise.all([
    import('../../../../server/sources/app/automations/automationScheduleWorker'),
    import('../../../../server/sources/storage/db'),
  ]);
  const { artifactId } = await runWithServerHttpBaseUrl(f.home.baseUrl,
    () => createCredentialedAccountArtifactStore({ token: f.home.token, encryption: null }).create({
      header: { v: 1, kind: 'prompt_doc.v2', title: 'Installed Account guide' },
      body: JSON.stringify({ v: 1, markdown: 'Installed Account guide.', createdAtMs: 1, updatedAtMs: 1 }),
    }));
  const terminal = createCliActionExecutorFromCredentials({
    credentials: f.installedCredentials, readCredentials: async () => f.installedCredentials,
    machineId: f.machineId, serverId: f.serverId, serverIdentityId: f.home.homeId, serverApiUrl: f.home.baseUrl,
  });
  const context = () => ({ surface: 'cli' as const, actionRequestId: randomUUID(), serverIdentityId: f.home.homeId });
  const agentTarget = { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } } as const;
  const scheduledAt = Date.now() + 2_000;
  const added = await terminal.execute('workflow.trigger.add', {
    project: { machineId: f.machineId, directory: f.directory },
    target: { kind: 'inline', definition: { version: 1, inputs: [], defaults: { agentTarget, conversation: { kind: 'fresh' } },
      roles: [{ roleId: 'builder', name: 'Builder', engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) },
        runsAs: { kind: 'background_run', intent: 'task' }, workspaceWrites: 'allow',
        instructions: [...roleInstructionsFromTextV1('Use the project conventions.'),
          { kind: 'reference', scope: 'user_prompt', id: 'guide', ref: { kind: 'doc', artifactId }, enabled: true, required: true }] }],
      blocks: [{ kind: 'step', id: 'background', document: { text: 'WORKFLOW_BACKGROUND_INPUT', references: [], attachments: [] },
        input: [], execution: { roleId: 'builder' }, result: { kind: 'text' } }],
    } },
    trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt } },
  }, context());
  if (!added.ok) throw new Error(JSON.stringify(added));
  const { triggerId } = WorkflowTriggerWriteResultV1Schema.parse(added.result);
  if (!triggerId) throw new Error('Missing timer trigger');

  const scheduler = startAutomationScheduleWorker();
  try {
    const run = await vi.waitFor(async () => {
      const row = await db.automationRun.findFirst({
        where: { triggerId, causeKind: 'trigger', causeTriggerKind: 'schedule' },
        select: { id: true, accountId: true, attempt: true, causeScheduledFor: true },
      });
      if (!row) throw new Error('Timer occurrence has not been admitted');
      expect(row.attempt).toBeGreaterThan(0);
      return row;
    }, { timeout: 45_000, interval: 250 });
    expect(run).toMatchObject({ accountId: f.home.accountId, causeScheduledFor: new Date(scheduledAt) });
    const invocation = await vi.waitFor(async () => {
      const listed = await terminal.execute('workflow.run.invocations.list', { runId: run.id, includeContent: true }, context());
      if (!listed.ok) throw new Error(JSON.stringify(listed));
      const detail = WorkflowInvocationListResultV1Schema.parse(listed.result).invocationDetails
        ?.find(item => item.progress.invocationPath.blockId === 'background');
      expect(detail?.index.lifecycle, JSON.stringify(detail?.progress)).toMatch(/^(completed|failed)$/);
      return detail;
    }, { timeout: 45_000, interval: 250 });
    expect(invocation?.index.lifecycle, JSON.stringify(invocation?.progress)).toBe('completed');
    expect(invocation?.progress).toMatchObject({ execution: { kind: 'detached_run' },
      result: expect.stringContaining('"roleBlocks":1,"inline":1,"requesterDocument":0,"installedDocument":1') });
  } finally {
    await scheduler.stop();
  }
}, 120_000);

it('finishes an owner background Role and keeps shared requester Run custody in its own Account', async () => {
    const context = { surface: 'rpc' as const, authority: 'present_user' as const, serverId: f.serverId,
      externalActionTarget: { kind: 'machine' as const, machineId: f.machineId,
        project: { machineId: f.machineId, directory: f.directory } } };
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'acme.project-launch', localId: 'agent' } };
    const request = (runId: string, connected = false,
      instructions: RoleInstructionsV1 = roleInstructionsFromTextV1('Use the project conventions.'),
      roleId = 'builder', approvalProfileId?: string) => ({ runId, executionTarget: { kind: 'session' as const }, source: { kind: 'inline' as const,
      definition: { version: 1 as const, inputs: [], defaults: {
        agentTarget, approvalProfileId,
        connectedServices: connected ? { v: 2 as const, bindingsByServiceId: {
          'acme.project-launch/upstream': { source: 'connected' as const, selection: 'profile' as const, profileId: 'guest-provider' },
        } } : null, conversation: { kind: 'fresh' as const },
      }, roles: [{ roleId, name: 'Workflow Role', instructions, workspaceWrites: 'allow' as const,
        engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) },
        runsAs: { kind: 'background_run' as const, intent: 'task' as const } }],
      blocks: [
        { kind: 'step' as const, id: 'background', document: { text: 'WORKFLOW_BACKGROUND_INPUT', references: [], attachments: [] },
          input: [], execution: { roleId }, result: { kind: 'text' as const } },
      ] },
    } });
    const runId = randomUUID();
    const executor = f.createActionExecutor();
    const artifactReads = vi.spyOn(axios, 'post');
    const settled = await (async () => {
      const started = await executor.execute('workflow.run.start', request(runId), context);
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
      const result = await executor.execute('workflow.run.wait', { runId, timeoutSeconds: 60 }, context);
      expect(artifactReads.mock.calls.filter(([url]) => url === `${f.home.baseUrl}/v1/artifacts/read`)).toHaveLength(0);
      return result;
    })().finally(() => artifactReads.mockRestore());
    expect(settled, JSON.stringify(settled)).toMatchObject({ ok: true });
    if (!settled.ok) throw new Error('Workflow observation refused');
    const listed = await executor.execute('workflow.run.invocations.list', { runId, includeContent: true }, context);
    expect(listed, JSON.stringify(listed)).toMatchObject({ ok: true });
    if (!listed.ok) throw new Error('Workflow persisted invocation read refused');
    const details = WorkflowInvocationListResultV1Schema.parse(listed.result).invocationDetails;
    const background = details?.find(detail => detail.progress.invocationPath.blockId === 'background');
    expect(background?.index.lifecycle, background?.progress.reason?.code).toBe('completed');
    expect(background?.progress).toMatchObject({ execution: { kind: 'detached_run' } });
    expect(background?.progress.result).toEqual(expect.stringContaining('git version '));
    expect(background?.progress.result).toEqual(expect.stringContaining('"roleBlocks":1,"inline":1,"requesterDocument":0,"installedDocument":0'));
    expect(WorkflowRunWaitResultV1Schema.parse(settled.result)).toMatchObject({
      observation: 'terminal', run: { id: runId, state: 'succeeded' },
    });

    const effects = await f.home.readWorkflowSessionEffects();
    expect(effects.runs.find(run => run.id === runId)).toMatchObject({ accountId: f.home.accountId, state: 'succeeded' });

    const saveDocument = (account: { token: string }, markdown: string) => runWithServerHttpBaseUrl(f.home.baseUrl,
      () => createCredentialedAccountArtifactStore({ token: account.token, encryption: null }).create({
        header: { v: 1, kind: 'prompt_doc.v2', title: markdown },
        body: JSON.stringify({ v: 1, markdown, createdAtMs: 1, updatedAtMs: 1 }),
      }));
    const withDocument = (artifactId: string, required = true): RoleInstructionsV1 => [
      ...roleInstructionsFromTextV1('Use the project conventions.'),
      { kind: 'reference', scope: 'user_prompt', id: 'guide', ref: { kind: 'doc', artifactId }, enabled: true, required },
    ];
    const privateDocument = await saveDocument(f.home, 'Installed Account guide.');
    const ownerDocumentRunId = randomUUID();
    const ownerDocumentStarted = await executor.execute('workflow.run.start',
      request(ownerDocumentRunId, false, withDocument(privateDocument.artifactId)), context);
    expect(ownerDocumentStarted, JSON.stringify(ownerDocumentStarted)).toMatchObject({ ok: true });
    const ownerDocumentInvocation = await vi.waitFor(async () => {
      const listed = await executor.execute('workflow.run.invocations.list', { runId: ownerDocumentRunId, includeContent: true }, context);
      if (!listed.ok) throw new Error(JSON.stringify(listed));
      const invocation = WorkflowInvocationListResultV1Schema.parse(listed.result).invocationDetails
        ?.find(detail => detail.progress.invocationPath.blockId === 'background');
      expect(invocation?.index.lifecycle, JSON.stringify(invocation?.progress)).toMatch(/^(completed|failed)$/);
      return invocation;
    }, { timeout: 20_000, interval: 250 });
    expect(ownerDocumentInvocation?.index.lifecycle, JSON.stringify(ownerDocumentInvocation?.progress)).toBe('completed');
    expect(ownerDocumentInvocation?.progress.input?.renderedText).toContain('Use the project conventions.');
    expect(JSON.stringify(ownerDocumentInvocation?.progress.input)).not.toContain('Installed Account guide.');
    expect(ownerDocumentInvocation?.progress).toMatchObject({ execution: { kind: 'detached_run' },
      result: expect.stringContaining('"roleBlocks":1,"inline":1,"requesterDocument":0,"installedDocument":1') });

    const member = await f.home.createMachineMember('admin');
    await mutateQualifiedConnectedAccountCredentialV4({ token: member.token, mutation: {
      ref: { service: { pluginId: 'acme.project-launch', localId: 'upstream' }, accountId: 'guest-provider' },
      authenticationModeId: 'token', expectedCredentialRevision: null, metadata: { scopes: [] },
      content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
        payload: { v: 1, values: { token: 'guest-provider-only' } }, randomBytes: size => new Uint8Array(size) }),
    } });
    const requesterDocument = await saveDocument(member, 'Requester project guide.');
    const guest = f.createActionExecutor(member);
    // The App confirms which computer will run the Workflow. The Home checks that confirmation.
    const startGuestWorkflow = async (id: string, artifactId: string) => {
      const guestRequest = WorkflowRunStartRequestV1Schema.parse(request(id, true, withDocument(artifactId), 'second_opinion'));
      const post = axios.post.bind(axios);
      const app = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => await post(url,
        url === `${f.home.baseUrl}${bindExternalActionExecutionAuthorizationHttpPathV1('workflow.run.start')}` ? { ...body as object,
          workflowRequesterConfirmation: { runId: id, inputDigest: computeActionInputApprovalDigestV1('workflow.run.start', guestRequest),
            requesterDisclosure: { custodianAccountId: f.home.accountId, effectiveAccessClass: 'full' } } } : body, config));
      return await guest.execute('workflow.run.start', guestRequest, context).finally(() => app.mockRestore());
    };
    const guestRunId = randomUUID();
    const guestStarted = await startGuestWorkflow(guestRunId, requesterDocument.artifactId);
    expect(guestStarted, JSON.stringify(guestStarted)).toMatchObject({ ok: true });
    const guestRead = await guest.execute('workflow.run.get', { runId: guestRunId, includeUsage: false }, context);
    expect(guestRead, JSON.stringify(guestRead))
      .toMatchObject({ ok: true, result: { run: { id: guestRunId } } });
    let guestSettled = await guest.execute('workflow.run.wait', { runId: guestRunId, timeoutSeconds: 60 }, context);
    while (guestSettled.ok && WorkflowRunWaitResultV1Schema.parse(guestSettled.result).observation === 'timeout'
      && WorkflowRunWaitResultV1Schema.parse(guestSettled.result).run.state === 'running') {
      guestSettled = await guest.execute('workflow.run.wait', { runId: guestRunId, timeoutSeconds: 60 }, context);
    }
    expect(guestSettled, JSON.stringify(guestSettled)).toMatchObject({ ok: true });
    if (!guestSettled.ok) throw new Error('Guest Workflow observation refused');
    const guestListed = await guest.execute('workflow.run.invocations.list', { runId: guestRunId, includeContent: true }, context);
    expect(guestListed, JSON.stringify(guestListed)).toMatchObject({ ok: true });
    if (!guestListed.ok) throw new Error('Guest Workflow persisted invocation read refused');
    const guestBackground = WorkflowInvocationListResultV1Schema.parse(guestListed.result).invocationDetails
      ?.find(detail => detail.progress.invocationPath.blockId === 'background');
    expect(guestBackground?.index.lifecycle, JSON.stringify({ guestSettled,
      reason: guestBackground?.progress.reason?.code })).toBe('completed');
    expect(guestBackground?.progress).toMatchObject({ execution: { kind: 'detached_run' } });
    expect(guestBackground?.progress.result).toEqual(expect.stringContaining('git version '));
    expect(guestBackground?.progress.result).toEqual(expect.stringContaining(
      '"roleBlocks":1,"inline":1,"requesterDocument":1,"installedDocument":0,"diff":0,"taskInput":0'));
    expect(JSON.stringify(guestBackground?.progress.input)).not.toMatch(/Requester project guide\.|Installed Account guide\./);
    if (guestBackground?.progress.execution?.kind !== 'detached_run') throw new Error('Missing detached Run');
    const retained = await readRetainedExecutionRunRecord(guestBackground.progress.execution.runId);
    expect(retained?.state.intentInput).toEqual({});
    expect(WorkflowRunWaitResultV1Schema.parse(guestSettled.result)).toMatchObject({
      observation: 'terminal', run: { id: guestRunId, state: 'succeeded' },
    });
    expect(await executor.execute('workflow.run.get', { runId: guestRunId, includeUsage: false }, context))
      .toMatchObject({ ok: false, errorCode: 'run_not_found' });
    expect(await guest.execute('workflow.run.get', { runId, includeUsage: false }, context))
      .toMatchObject({ ok: false, errorCode: 'run_not_found' });
    const sharedEffects = await f.home.readWorkflowSessionEffects();
    expect(sharedEffects.runs.find(run => run.id === guestRunId)).toMatchObject({ accountId: member.accountId, state: 'succeeded' });

    const nativeOpens = join(f.directory, '.native-run-opens');
    const launchedBeforeRefusals = await readFile(nativeOpens, 'utf8');
    for (const artifactId of [randomUUID(), privateDocument.artifactId]) {
      const refusedRunId = randomUUID();
      const started = await startGuestWorkflow(refusedRunId, artifactId);
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
      const background = await vi.waitFor(async () => {
        const listed = await guest.execute('workflow.run.invocations.list', { runId: refusedRunId, includeContent: true }, context);
        if (!listed.ok) throw new Error(JSON.stringify(listed));
        const invocation = WorkflowInvocationListResultV1Schema.parse(listed.result).invocationDetails
          ?.find(detail => detail.progress.invocationPath.blockId === 'background');
        expect(invocation?.index.lifecycle, JSON.stringify(invocation?.progress)).toBe('failed');
        return invocation;
      }, { timeout: 20_000, interval: 250 });
      expect(background?.progress.reason).toMatchObject({ code: 'attachment_unavailable' });
      expect(background?.progress.execution).toBeUndefined();
      expect(background?.progress.result).toBeUndefined();
      expect(await readFile(nativeOpens, 'utf8')).toBe(launchedBeforeRefusals);
    }

    const readBackground = async (id: string) => {
      const listed = await executor.execute('workflow.run.invocations.list', { runId: id, includeContent: true }, context);
      if (!listed.ok) throw new Error(JSON.stringify(listed));
      return WorkflowInvocationListResultV1Schema.parse(listed.result).invocationDetails
        ?.find(detail => detail.progress.invocationPath.blockId === 'background');
    };
    const optionalRunId = randomUUID();
    const optional = await executor.execute('workflow.run.start',
      request(optionalRunId, false, withDocument(randomUUID(), false)), context);
    expect(optional, JSON.stringify(optional)).toMatchObject({ ok: true });
    const optionalDone = await vi.waitFor(async () => {
      const invocation = await readBackground(optionalRunId);
      expect(invocation?.index.lifecycle, JSON.stringify(invocation?.progress)).toBe('completed');
      return invocation;
    }, { timeout: 20_000, interval: 250 });
    expect(optionalDone?.progress.result).toEqual(expect.stringContaining(
      '"roleBlocks":1,"inline":1,"requesterDocument":0,"installedDocument":0'));

    const profile = ApprovalProfileArtifactV1Schema.parse({ kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: {
      name: 'Ask before opening a Workflow background Run',
      actions: { [EXECUTION_RUN_START_ACTION_ID_V1]: { approvalRequiredSurfaces: ['agent'] } },
    } });
    const { artifactId: profileId } = await runWithServerHttpBaseUrl(f.home.baseUrl,
      () => createCredentialedAccountArtifactStore(f.installedCredentials).create({
        header: buildApprovalProfileArtifactHeaderV1(profile), body: JSON.stringify(profile),
      }));
    const heldRunId = randomUUID();
    const heldStart = await executor.execute('workflow.run.start',
      request(heldRunId, false, withDocument(privateDocument.artifactId), 'builder', profileId), context);
    expect(heldStart, JSON.stringify(heldStart)).toMatchObject({ ok: true });
    const held = await vi.waitFor(async () => {
      const invocation = await readBackground(heldRunId);
      expect(invocation?.index.lifecycle, JSON.stringify(invocation?.progress)).toBe('waiting_for_approval');
      return invocation;
    }, { timeout: 20_000, interval: 250 });
    expect(held?.progress.input?.renderedText).toContain('Use the project conventions.');
    expect(JSON.stringify(held?.progress.input)).not.toContain('Installed Account guide.');
    if (held?.progress.execution?.kind !== 'action') throw new Error('Missing detached start approval');
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(held.progress.execution.output);
    const terminal = createCliActionExecutorFromCredentials({
      credentials: f.installedCredentials, readCredentials: async () => f.installedCredentials, machineId: f.machineId,
      serverId: f.serverId, serverIdentityId: f.home.homeId, serverApiUrl: f.home.baseUrl,
    });
    const terminalContext = { surface: 'cli' as const, actionRequestId: randomUUID(), serverIdentityId: f.home.homeId };
    const approval = await terminal.execute('approval.request.get', { artifactId }, terminalContext);
    expect(approval, JSON.stringify(approval)).toMatchObject({ ok: true, result: { request: { status: 'open' } } });
    if (!approval.ok) throw new Error('Detached start approval read refused');
    const { request: { preview } } = ApprovalRequestGetResultV1Schema.parse(approval.result);
    expect(JSON.stringify(preview)).toContain('Use the project conventions.');
    expect(JSON.stringify(preview)).not.toContain('Installed Account guide.');
    const allowed = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' });
    expect(allowed, JSON.stringify(allowed)).toMatchObject({ ok: true });
    const settledApproval = await terminal.execute('approval.request.get', { artifactId },
      { ...terminalContext, actionRequestId: randomUUID() });
    expect(settledApproval, JSON.stringify(settledApproval)).toMatchObject({ ok: true, result: { request: { status: 'executed' } } });
    await vi.waitFor(async () => {
      const invocation = await readBackground(heldRunId);
      expect(invocation?.index.lifecycle, JSON.stringify(invocation?.progress)).toBe('completed');
      expect(invocation?.progress.result).toEqual(expect.stringContaining(
        '"roleBlocks":1,"inline":1,"requesterDocument":0,"installedDocument":1'));
    }, { timeout: 20_000, interval: 250 });
}, 180_000);
