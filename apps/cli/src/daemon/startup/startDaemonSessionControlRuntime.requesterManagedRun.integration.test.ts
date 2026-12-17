import { expect, it, vi } from 'vitest';
import { access, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import axios from 'axios';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createAttachedManagedRunControlTransport, createAttachedManagedRunFixture } from './startDaemonSessionControlRuntime.accountManagedRun.testkit';
import { dispatchCurrentAgentRuntimeDaemonServiceRequest } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient';
import { createEncryptedRpcTestClient } from '@/rpc/handlers/encryptedRpc.testkit';
import { registerExecutionRunRpcHandlers } from '@/rpc/handlers/executionRuns/registerExecutionRunRpcHandlers';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { AgentRuntimeDaemonServiceResponseV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { decodeRunnerDaemonPluginServiceWireValueV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';

async function expectAdmittedRequesterFacts(fixture: Awaited<ReturnType<typeof createAttachedManagedRunFixture>>) {
  const response = await fixture.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'session_home' } });
  await expect(response).toMatchObject({
    ok: true,
    result: { kind: 'admitted_facts', facts: { kind: 'session_home', homeServerIdentityId: 'home' } },
  });
}

it('projects Run settings from the bound requester when the installed Account differs', async () => {
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId: 'guest',
    requesterSettings: { executionRunsNotifyParentOnCompletionDefault: true } });
  try {
    expect(fixture.snapshot.settings.executionRunsNotifyParentOnCompletionDefault).toBe(false);
    expect(fixture.requester?.bootstrap.attribution.accountId).toBe('guest');
    const runnerWitness = vi.spyOn(fixture.context, 'isCurrent');
    const reply = AgentRuntimeDaemonServiceResponseV1Schema.parse(await fixture.dispatch({
      kind: 'admitted_facts.read', demand: { kind: 'execution_run_settings' },
    }));
    expect(reply).toMatchObject({ ok: true, result: { kind: 'admitted_facts', facts: {
      kind: 'execution_run_settings', settings: { executionRunsNotifyParentOnCompletionDefault: true },
    } } });
    // Runner custody is needed at dispatch admission and when returning protected Settings.
    expect(runnerWitness).toHaveBeenCalledTimes(2);
  } finally { await fixture.cleanup(); }
});

it("refuses an E2EE guest's Review on another person's Machine through the Run settings the daemon withholds", async () => {
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId: 'guest',
    requesterEncryption: 'e2ee', coldProviderCatalog: true });
  const transport = await createAttachedManagedRunControlTransport(fixture);
  let registration: ReturnType<typeof registerExecutionRunRpcHandlers> | undefined;
  let runHost: ExecutionRunHostBridge | undefined;
  try {
    expect(fixture.requester?.bootstrap.settingsWithheld).toBe(true);
    const client = createEncryptedRpcTestClient({ scopePrefix: 'parent-session', callerAuthority: 'present_user',
      registerHandlers: rpc => {
        registration = registerExecutionRunRpcHandlers(rpc, { sessionId: 'parent-session', cwd: fixture.fixture.happyHomeDir,
          parentProvider: 'claude', sendAcp: async () => {},
          onManagerCreated: host => { runHost = host; },
          // The runner's private daemon transport, as its Session runtime reads Run settings.
          readProtectedRunSettings: async () => {
            const response = await dispatchCurrentAgentRuntimeDaemonServiceRequest({ authority: transport.authority, timeoutMs: null,
              createRequest: token => ({ v: 1, context: { token, sessionId: 'parent-session' },
                operation: { kind: 'admitted_facts.read', demand: { kind: 'execution_run_settings' } } }) });
            if (!response.ok || response.result.kind !== 'admitted_facts' || response.result.facts.kind !== 'execution_run_settings') {
              throw new Error(`Expected admitted Run settings: ${JSON.stringify(response)}`);
            }
            return response.result.facts.settings;
          },
        });
      },
    });
    const reply = await client.call(SESSION_RPC_METHODS.EXECUTION_RUN_START, {
      intent: 'review', modelSelection: null,
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: 'Review the change.',
      permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    });
    expect(reply).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable',
      details: { executionRunStart: { runCreation: 'noRunCreated' } },
      failureCause: { phase: 'requester.settings', nativeErrorReason: 'requester_settings_withheld' },
    });
    expect(runHost?.listPublic()).toEqual([]);
  } finally {
    registration?.dispose();
    try { await transport.cleanup(); } finally { await fixture.cleanup(); }
  }
});

it('prepares an explicitly selected attached Run skill through the captured requester facts', async () => {
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true });
  const requester = fixture.requester;
  if (!requester) throw new Error('Expected actual issued requester');
  const home = vi.mocked(axios.get);
  const homeRead = home.getMockImplementation();
  if (!homeRead) throw new Error('Expected requester Home boundary');
  const authenticatedPromptReads: string[] = [];
  home.mockImplementation(async (url: string, config) => {
    if (new URL(url).pathname === '/v1/account/entity-rows/prompt-library') {
      authenticatedPromptReads.push(String(config?.headers?.Authorization ?? ''));
      return { status: 200, data: { status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
        key, revision: 1, content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) },
      })) } };
    }
    return await homeRead(url, config);
  });
  try {
    await expectAdmittedRequesterFacts(fixture);
    const response = await fixture.dispatch({ kind: 'admitted_facts.read', demand: {
      kind: 'selected_skills', runId: 'attached-skills', agentId: 'opencode', directory: fixture.directory,
      capabilitySelection: { skills: { forceIncludeSkillIds: ['happier:happier'] } },
    } });
    expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { kind: 'admitted_facts', facts: {
      kind: 'selected_skills', plan: { plan: 'index' }, indexItems: expect.arrayContaining([expect.objectContaining({ skillId: 'happier:happier' })]),
    } } });
    expect(authenticatedPromptReads).toEqual([`Bearer ${requester.bootstrap.credentials.token}`]);
    expect(requester.bootstrap.credentials.token).not.toBe(fixture.credentials.token);
  } finally { await fixture.cleanup(); }
});

it('prepares an explicitly selected native Claude skill through the daemon-owned skill store', async () => {
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, includeBundledDeclarations: true });
  const requester = fixture.requester;
  if (!requester) throw new Error('Expected actual issued requester');
  const home = vi.mocked(axios.get);
  const homeRead = home.getMockImplementation();
  if (!homeRead) throw new Error('Expected requester Home boundary');
  const authenticatedPromptReads: string[] = [];
  home.mockImplementation(async (url: string, config) => {
    if (new URL(url).pathname === '/v1/account/entity-rows/prompt-library') {
      authenticatedPromptReads.push(String(config?.headers?.Authorization ?? ''));
      return { status: 200, data: { status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
        key, revision: 1, content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) },
      })) } };
    }
    return await homeRead(url, config);
  });
  try {
    await expectAdmittedRequesterFacts(fixture);
    const response = await fixture.dispatch({ kind: 'admitted_facts.read', demand: {
      kind: 'selected_skills', runId: 'attached-claude-skills', agentId: 'claude', directory: fixture.directory,
      capabilitySelection: { skills: { forceIncludeSkillIds: ['happier:happier'] } },
    } });
    expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { kind: 'admitted_facts', facts: {
      kind: 'selected_skills', plan: { plan: 'session_dir' }, delivery: {
        items: expect.arrayContaining([expect.objectContaining({ skillId: 'happier:happier' })]),
      },
    } } });
    expect(authenticatedPromptReads).toEqual([`Bearer ${requester.bootstrap.credentials.token}`]);
    expect(requester.bootstrap.credentials.token).not.toBe(fixture.credentials.token);
  } finally { await fixture.cleanup(); }
});

it('preserves selected skill preparation failure separately from retired requester facts', async () => {
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId: 'guest', includeBundledDeclarations: true });
  try {
    const requester = fixture.requester;
    const home = vi.mocked(axios.get);
    const homeRead = home.getMockImplementation();
    if (!requester || !homeRead) throw new Error('Expected the issued requester and Home transport');
    home.mockImplementation(async (url: string, config) => new URL(url).pathname === '/v1/account/entity-rows/prompt-library'
      ? { status: 200, data: { status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
        key, revision: 1, content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) },
      })) } }
      : await homeRead(url, config));
    const transport = await createAttachedManagedRunControlTransport(fixture);
    try {
      const readSkills = (runId: string) => dispatchCurrentAgentRuntimeDaemonServiceRequest({ authority: transport.authority,
        createRequest: token => ({ v: 1, context: { token, sessionId: transport.authority.sessionId },
          operation: { kind: 'admitted_facts.read', demand: { kind: 'selected_skills', runId, agentId: 'claude',
            directory: fixture.directory, capabilitySelection: { skills: { v: 1, forceIncludeSkillIds: ['happier:happier'], forceExcludeSkillIds: [] } },
          } },
        }),
      });
      const control = await readSkills('skills-control');
      expect(control, JSON.stringify(control)).toMatchObject({ ok: true, result: { facts: { delivery: {
        items: expect.arrayContaining([expect.objectContaining({ skillId: 'happier:happier' })]),
      } } } });
      const ownerDirectory = join(fixture.fixture.happyHomeDir, 'skills', 'sessions', transport.authority.sessionId, 'runs');
      await mkdir(ownerDirectory, { recursive: true });
      const obstruction = join(ownerDirectory, 'skills-retry');
      await writeFile(obstruction, '', { flag: 'wx' });
      const refused = await readSkills('skills-retry');
      expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, error: { code: 'materialize_failed', failureCause: { errorCode: 'materialize_failed' } } });
      await rm(obstruction, { force: true });
      await expect(readSkills('skills-retry')).resolves.toMatchObject({ ok: true, result: { facts: { delivery: {
        items: expect.arrayContaining([expect.objectContaining({ skillId: 'happier:happier' })]),
      } } } });
      await requester.dispose();
      await expect(readSkills('skills-retry')).resolves.toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
    } finally { await transport.cleanup(); }
  } finally { await fixture.cleanup(); }
});

it('retires each attached selected MCP preparation by its private lease without retiring a sibling or replacement', async () => {
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true });
  const demand = (runId: string, executionRunOccurrenceId: string) => ({ kind: 'selected_mcp' as const,
    runId, executionRunOccurrenceId, agentId: 'opencode', directory: fixture.directory,
    capabilitySelection: { mcp: { forceIncludeServerIds: [] } } });
  const read = async (runId: string, executionRunOccurrenceId: string) => {
    const response = await fixture.dispatch({ kind: 'admitted_facts.read', demand: demand(runId, executionRunOccurrenceId) });
    expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { kind: 'admitted_facts', facts: {
      kind: 'selected_mcp', preparationId: expect.any(String),
    } } });
    if (!response.ok || response.result.kind !== 'admitted_facts' || response.result.facts.kind !== 'selected_mcp') {
      throw new Error('Expected selected MCP facts');
    }
    return response.result.facts;
  };
  const release = async (runId: string, preparationId: string) => await fixture.dispatch({
    kind: 'admitted_facts.release', demand: { kind: 'selected_mcp', runId, preparationId },
  });
  try {
    const older = await read('attached-replaced', 'attached-occurrence-old');
    const sibling = await read('attached-sibling', 'attached-occurrence-sibling');
    const replacement = await read('attached-replaced', 'attached-occurrence-replacement');
    expect(replacement.preparationId).not.toBe(older.preparationId);

    await expect(release('attached-replaced', older.preparationId)).resolves.toMatchObject({
      ok: true, result: { kind: 'admitted_facts.released' },
    });
    await expect(release('attached-replaced', older.preparationId)).resolves.toMatchObject({
      ok: false, error: { code: 'requester_admitted_facts_unavailable' },
    });
    await expect(release('attached-sibling', sibling.preparationId)).resolves.toMatchObject({
      ok: true, result: { kind: 'admitted_facts.released' },
    });
    // The older binding may finish after its replacement. Its exact lease must
    // not take the replacement's daemon relay or registry lease with it.
    await expect(release('attached-replaced', replacement.preparationId)).resolves.toMatchObject({
      ok: true, result: { kind: 'admitted_facts.released' },
    });
    // The parent retains its established cleanup chain for its own later
    // retirement; completed child handles cannot unregister that parent owner.
    expect(fixture.spawnResourceCleanupByKey.has(fixture.tracked.trackingKey)).toBe(true);
  } finally { await fixture.cleanup(); }
});

it('prepares the bound Session Voice prompt in the admitted requester Account', async () => {
  // The fixture Home answers the prompt library only when it has a Role row to serve.
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId: 'guest',
    requesterReviewerRole: () => ({ revision: 1, instructions: 'Reviewer instructions for guest.' }) });
  try {
    const requester = fixture.requester;
    const home = vi.mocked(axios.get);
    const homeRead = home.getMockImplementation();
    if (!requester || !homeRead) throw new Error('Expected the issued requester and Home boundary');
    const promptReaders: string[] = [];
    home.mockImplementation(async (url: string, config) => {
      if (new URL(url).pathname === '/v1/account/entity-rows/prompt-library') {
        promptReaders.push(String(config?.headers?.Authorization ?? ''));
        return { status: 200, data: { status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
          key, revision: 1, content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) },
        })) } };
      }
      return await homeRead(url, config);
    });
    const response = await fixture.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'session_voice_prompt' } });
    expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { kind: 'admitted_facts', facts: {
      kind: 'session_voice_prompt', preparation: { systemAppendBlocks: expect.any(Array), disabledActionIds: expect.any(Array) },
    } } });
    expect(promptReaders).toContain(`Bearer ${requester.bootstrap.credentials.token}`);
    expect(promptReaders).not.toContain(`Bearer ${fixture.credentials.token}`);
    await requester.dispose();
    await expect(fixture.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'session_voice_prompt' } }))
      .resolves.toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
  } finally { await fixture.cleanup(); }
});

it.each(['account', 'guest'])('admits a cold captured Account (%s) through the Run snapshot preparer and never falls back', async (requesterAccountId) => {
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId, coldProviderCatalog: true,
    browserStartup: { resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
      features: { providers: { enabled: true } }, capabilities: {},
    }) }) } });
  let snapshotId: string | undefined;
  try {
    const requester = fixture.requester;
    if (!requester) throw new Error('Expected actual requester');
    expect(requester.readAccountSettingsSnapshot().providerConnectionsCatalog).toBeUndefined();
    const ambient = getActiveAccountSettingsSnapshot();
    if (requesterAccountId === 'guest') {
      expect(fixture.proof.expectedAccountSettingsScopeKey).not.toBe(fixture.snapshot.scopeKey);
      const intent = fixture.fixture.gateway?.purposeBindings.bindings[0];
      if (!intent || intent.target.kind !== 'account') throw new Error('Expected canonical bound purpose');
      await expect(fixture.dispatch({ kind: 'provider_managed.purpose.resolve', requestId: 'custodian-scope',
        purpose: intent.purpose, target: intent.target, serviceRefs: [intent.target.account.service],
        expectedAccountSettingsScopeKey: fixture.snapshot.scopeKey,
      })).resolves.toMatchObject({ ok: false, error: { code: 'provider_endpoint_unavailable',
        failureCause: { nativeErrorReason: 'request_settings_scope_mismatch' },
      } });
    }
    const acquired = AgentRuntimeDaemonServiceResponseV1Schema.parse(await fixture.dispatch({ kind: 'execution_run.snapshot.acquire_v1',
      backendTarget: { kind: 'backend', backendId: fixture.fixture.agentId } }));
    if (!acquired.ok || acquired.result.kind !== 'execution_run.snapshot') throw new Error('Expected real Run snapshot');
    snapshotId = acquired.result.snapshotId;
    const legacy = await fixture.dispatchRequest({ v: 1, context: { token: 'a'.repeat(43), sessionId: 'parent-session', executionRunSnapshotId: snapshotId },
      operation: { kind: 'execution_run.provider.admit_v1', selection: { agentTargetKey: fixture.fixture.agentTargetKey,
        providerConnectionId: 'run-gateway', modelId: 'example' }, backendTarget: { kind: 'backend', backendId: fixture.fixture.agentId },
        agentId: fixture.fixture.agentId, runId: fixture.proof.executionRunId, expectedAccountSettingsScopeKey: fixture.proof.expectedAccountSettingsScopeKey } });
    expect(legacy).toMatchObject({ ok: true, result: { kind: 'execution_run.provider.admitted', ok: true } });
    expect(requester.readAccountSettingsSnapshot().providerConnectionsCatalog).toBeUndefined();
    await expect(access(join(fixture.directory, 'gateway-started'))).rejects.toMatchObject({ code: 'ENOENT' });
    const response = await fixture.dispatchRequest({ v: 1, context: { token: 'a'.repeat(43), sessionId: 'parent-session', executionRunSnapshotId: snapshotId },
      operation: { kind: 'execution_run.provider.prepare_v1', selection: { agentTargetKey: fixture.fixture.agentTargetKey,
        providerConnectionId: 'run-gateway', modelId: 'example' }, backendTarget: { kind: 'backend', backendId: fixture.fixture.agentId },
        agentId: fixture.fixture.agentId, runId: fixture.proof.executionRunId,
        controllerOccurrenceId: fixture.proof.executionRunOccurrenceId,
        expectedAccountSettingsScopeKey: fixture.proof.expectedAccountSettingsScopeKey } });
    expect(response, JSON.stringify({ response, source: fixture.sourceDiagnostics })).toMatchObject({ ok: true, result: { kind: 'execution_run.provider.prepared', ok: true } });
    if (!response.ok || response.result.kind !== 'execution_run.provider.prepared' || !response.result.ok) throw new Error('Expected prepared Run');
    expect(requester.readAccountSettingsSnapshot().providerConnectionsCatalog?.status).toBe('ready');
    expect(getActiveAccountSettingsSnapshot()).toBe(ambient);
    expect(requester.bootstrap.credentials.token).not.toBe(fixture.credentials.token);
    expect(fixture.proof.expectedAccountSettingsScopeKey).toBe(requester.readAccountSettingsSnapshot().scopeKey);
    expect(requester.readAccountSettingsSnapshot()).not.toBe(ambient);
    expect(requester.bootstrap.attribution.accountId).toBe(requesterAccountId);
    const intent = fixture.fixture.gateway?.purposeBindings.bindings[0];
    if (!intent || intent.target.kind !== 'account') throw new Error('Expected canonical bound purpose');
    await expect(fixture.dispatch({ kind: 'provider_managed.purpose.resolve', requestId: 'issued-purpose',
      purpose: intent.purpose, target: intent.target, serviceRefs: [intent.target.account.service],
      expectedAccountSettingsScopeKey: fixture.proof.expectedAccountSettingsScopeKey,
    })).resolves.toMatchObject({ ok: true, result: { kind: 'provider_managed.purpose', binding: intent } });
    await expect(access(join(fixture.directory, 'gateway-started'))).resolves.toBeUndefined();
    const environment = new Map(response.result.environmentOverlay.map(entry => [entry.name, entry.value]));
    const endpoint = environment.get('RUN_PROVIDER_URL');
    const token = environment.get('RUN_PROVIDER_TOKEN');
    if (!endpoint || !token) throw new Error('Expected admitted Run endpoint materialization');
    const send = () => fetch(`${endpoint}/responses`, { method: 'POST', headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ model: 'example', input: 'hello' }) });
    expect((await send()).ok).toBe(true);
    // A live managed parent has its own applied binding. The child already
    // acquired the Run-scoped consumer above; its PluginServices must not
    // reconstruct the parent's Session-scoped managed Provider invocation.
    fixture.tracked.runnerAgentSourceCustodyV1 = fixture.context.retainedAgent.sourceCustody;
    fixture.tracked.runnerProcessIdentity = fixture.context.runner;
    fixture.tracked.spawnOptions = { ...fixture.tracked.spawnOptions!,
      modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: fixture.fixture.agentTargetKey,
        providerConnectionId: fixture.proof.runtimeBindingBasis.connectionId, modelId: 'example' } },
      providerBindingMetadataV1: fixture.authorization.sessionBindingMetadata };
    const prepared = await fixture.dispatchRequest({ v: 1,
      context: { token: 'a'.repeat(43), sessionId: 'parent-session', executionRunSnapshotId: snapshotId },
      operation: { kind: 'plugin_services.prepare_v1', requestId: 'child-prepare', invocationId: fixture.proof.executionRunId,
        executionRunCwd: fixture.fixture.happyHomeDir } });
    expect(prepared, JSON.stringify(prepared)).toMatchObject({ ok: true, result: { kind: 'plugin_services.result_v1' } });
    if (!prepared.ok || prepared.result.kind !== 'plugin_services.result_v1') throw new Error('Expected child PluginServices');
    expect(decodeRunnerDaemonPluginServiceWireValueV1(prepared.result.value)).not.toHaveProperty('managedProvider');
    expect((await send()).ok).toBe(true);
    await expect(fixture.dispatchRequest({ v: 1,
      context: { token: 'a'.repeat(43), sessionId: 'parent-session', executionRunSnapshotId: snapshotId },
      operation: { kind: 'plugin_services.close_v1', requestId: 'child-close', invocationId: fixture.proof.executionRunId } }))
      .resolves.toMatchObject({ ok: true });
    expect((await send()).ok).toBe(true);
    const rootSnapshot = getActiveAccountSettingsSnapshot();
    await requester.bootstrap.dispose();
    expect(await requester.isCurrent()).toBe(false);
    expect(() => requester.readAccountSettingsSnapshot()).toThrow('requester_account_context_unavailable');
    await expect(send()).resolves.toMatchObject({ status: 503, ok: false });
    await expect(fixture.dispatch({ kind: 'provider_managed.binding.read', requestId: 'issued-no-handle', ...fixture.proof }))
      .resolves.toMatchObject({ ok: false, error: { code: 'provider_endpoint_unavailable' } });
    expect(getActiveAccountSettingsSnapshot()).toBe(rootSnapshot);
  } finally {
    if (snapshotId) await fixture.dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId });
    await fixture.cleanup();
  }
});

it.each(['account', 'guest'])('answers each Role overrides demand with the bound requester (%s) own current Account Role', async (requesterAccountId) => {
  // 'account' is the protected own-Machine launch (custodian == requester). For
  // 'guest', the fixture Home refuses any bearer but the guest's, so the
  // installed Account's catalog is never read or returned.
  let role = { revision: 1, instructions: `Reviewer instructions for ${requesterAccountId}.` };
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId,
    requesterReviewerRole: () => role });
  try {
    const readOverrides = async () => AgentRuntimeDaemonServiceResponseV1Schema.parse(await fixture.dispatch({
      kind: 'admitted_facts.read', demand: { kind: 'role_overrides' },
    }));
    const current = () => ({ ok: true, result: { kind: 'admitted_facts', facts: {
      kind: 'role_overrides', accountId: requesterAccountId,
      overrides: { status: 'ready', overrides: { reviewer: { roleId: 'reviewer', instructionsOverride: role.instructions } } },
    } } });
    expect(await readOverrides()).toEqual(current());
    // The person edits the Role while the Session stays tracked; the next Run must use it.
    role = { revision: 2, instructions: `Edited Reviewer instructions for ${requesterAccountId}.` };
    expect(await readOverrides()).toEqual(current());
  } finally { await fixture.cleanup(); }
});

it('refuses the Role overrides demand for a Session without an admitted requester', async () => {
  let roleReads = 0;
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: false,
    requesterReviewerRole: () => { roleReads += 1; return { revision: 1, instructions: 'Installed Account instructions.' }; } });
  try {
    roleReads = 0;
    expect(await fixture.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'role_overrides' } }))
      .toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
    expect(roleReads).toBe(0);
  } finally { await fixture.cleanup(); }
});
