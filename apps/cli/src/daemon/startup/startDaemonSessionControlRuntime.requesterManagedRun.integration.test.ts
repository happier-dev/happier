import { afterEach, expect, it, vi } from 'vitest';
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
import { FeaturesResponseSchema, SessionCapabilitySelectionV1Schema } from '@happier-dev/protocol';
import { FIRST_PARTY_SKILLS_V1 } from '@happier-dev/protocol/prompts/library/skills/firstPartySkillsV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { decodeRunnerDaemonPluginServiceWireValueV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';

import { buildAppendSystemPromptBaseV1 } from '@happier-dev/protocol/prompts/buildAppendSystemPromptBaseV1';
import { DEFAULT_CODING_PROMPT_BEHAVIOR_V1 } from '@happier-dev/protocol/prompts/codingPromptBehaviorV1';
import { projectSessionHostRequesterSettings, readSessionHostRequesterSettingsContext } from '@/agent/runtime/lifecycle/sessionHostRequesterSettings';

const notices = vi.hoisted(() => [] as unknown[]);
// The Session host's local socket is the process boundary; capture what the person is shown.
vi.mock('@/session/transport/rpc/localSessionRpcChannel', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/localSessionRpcChannel')>(),
  publishLocalSessionCapabilityNotice: async (input: { notice: unknown }) => { notices.push(input.notice); },
}));
afterEach(() => { notices.length = 0; });

async function expectAdmittedRequesterFacts(fixture: Awaited<ReturnType<typeof createAttachedManagedRunFixture>>) {
  const response = await fixture.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'session_home' } });
  await expect(response).toMatchObject({
    ok: true,
    result: { kind: 'admitted_facts', facts: { kind: 'session_home', homeServerIdentityId: 'home' } },
  });
}

it('uses the bound requester’s helper advice setting for Session and Run settings', async () => {
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId: 'guest',
    requesterSettings: {
      executionRunsNotifyParentOnCompletionDefault: true,
      codingPromptBehaviorV1: { ...DEFAULT_CODING_PROMPT_BEHAVIOR_V1, workingWithHelpersGuidance: false },
    } });
  try {
    expect(fixture.snapshot.settings.executionRunsNotifyParentOnCompletionDefault).toBe(false);
    const requester = fixture.requester;
    if (!requester) throw new Error('Expected the guest requester to be bound');
    const { attribution } = requester.bootstrap;
    expect(attribution.accountId).toBe('guest');
    expect(buildAppendSystemPromptBaseV1({ settings: fixture.snapshot.settings })).toContain('## Working with helpers');

    const scope = { accountId: attribution.accountId, serverId: attribution.serverId, sessionId: 'parent-session', versionFloor: 0 };
    const snapshot = requester.readAccountSettingsSnapshot();
    const target = { kind: 'backend', backendId: fixture.fixture.agentId } as const;
    const launchSettings = projectSessionHostRequesterSettings(scope, snapshot, target);
    const withheld = projectSessionHostRequesterSettings(scope, snapshot, target, true);
    expect(withheld.admitted?.values).not.toHaveProperty('codingPromptBehaviorV1');
    const sessionSettings = readSessionHostRequesterSettingsContext(launchSettings)?.settings;
    const sessionPrompt = buildAppendSystemPromptBaseV1({ settings: sessionSettings });
    expect(sessionPrompt).not.toContain('## Working with helpers');
    expect(sessionPrompt).toContain('## How to take on work');
    const runnerWitness = vi.spyOn(fixture.context, 'isCurrent');
    const reply = AgentRuntimeDaemonServiceResponseV1Schema.parse(await fixture.dispatch({
      kind: 'admitted_facts.read', demand: { kind: 'execution_run_settings' },
    }));
    expect(reply).toMatchObject({ ok: true, result: { kind: 'admitted_facts', facts: {
      kind: 'execution_run_settings', settings: { executionRunsNotifyParentOnCompletionDefault: true },
    } } });
    if (!reply.ok || reply.result.kind !== 'admitted_facts' || reply.result.facts.kind !== 'execution_run_settings') {
      throw new Error('Expected the guest Run settings');
    }
    const runPrompt = buildAppendSystemPromptBaseV1({ settings: reply.result.facts.settings });
    expect(runPrompt).not.toContain('## Working with helpers');
    expect(runPrompt).toContain('## How to take on work');
    // Runner custody is needed at dispatch admission and when returning protected Settings.
    expect(runnerWitness).toHaveBeenCalledTimes(2);
  } finally { await fixture.cleanup(); }
});

const noRoleChanges = { changes: { status: 'ready' as const, overrides: {} }, own: { status: 'ready' as const, entries: [] }, leftOut: [] };
it.each([
  { start: 'brought no Roles', roles: undefined, refusal: { errorCode: 'requester_account_material_unavailable',
    failureCause: { phase: 'requester.settings', nativeErrorReason: 'requester_settings_withheld' } } },
  { start: 'could not bring the changed reviewer', roles: { ...noRoleChanges,
    leftOut: [{ roleId: 'reviewer', name: 'Reviewer', reason: 'library_document' as const }] },
  refusal: { errorCode: 'role_target_unavailable', error: expect.stringMatching(/“Reviewer”.*document from your library/u),
    details: { roleLeftOut: { roleId: 'reviewer', name: 'Reviewer', reason: 'library_document' } } } },
  { start: 'brought their Roles', roles: noRoleChanges, refusal: undefined },
])("answers an E2EE guest's Review on another person's Machine when their start $start", async ({ roles, refusal }) => {
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId: 'guest',
    requesterEncryption: 'e2ee', coldProviderCatalog: true });
  const transport = await createAttachedManagedRunControlTransport(fixture);
  let registration: ReturnType<typeof registerExecutionRunRpcHandlers> | undefined;
  let runHost: ExecutionRunHostBridge | undefined;
  try {
    expect(fixture.requester?.bootstrap.settingsWithheld).toBe(true);
    fixture.tracked.scopedSessionRequester = { attribution: fixture.requester!.bootstrap.attribution, homeServerIdentityId: 'home',
      ...(roles ? { startValues: { roles } } : {}) };
    const client = createEncryptedRpcTestClient({ scopePrefix: 'parent-session', callerAuthority: 'present_user',
      registerHandlers: rpc => {
        registration = registerExecutionRunRpcHandlers(rpc, { sessionId: 'parent-session', cwd: fixture.fixture.happyHomeDir,
          parentProvider: 'claude', sendAcp: async () => {},
          resolveRunReportPolicy: fixture.resolveRunReportPolicy,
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
      intent: 'review', modelSelection: null, connectedServices: null,
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: 'Review the change.',
      permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    });
    if (!refusal) {
      // Nothing about Roles or Settings stops it any more: it asks for the daemon's admission, which this fixture doesn't serve.
      expect(reply).toMatchObject({ ok: false, error: 'Daemon admission is unavailable' });
      return;
    }
    expect(reply).toMatchObject({ ok: false, ...refusal, details: { executionRunStart: { runCreation: 'noRunCreated' } } });
    expect(reply).toMatchObject(refusal);
    expect(runHost?.listPublic()).toEqual([]);
  } finally {
    registration?.dispose();
    try { await transport.cleanup(); } finally { await fixture.cleanup(); }
  }
});

it("starts an E2EE guest's Session and its Run without the skills and tool servers the daemon can't read, and lets the Session end", async () => {
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId: 'guest',
    requesterEncryption: 'e2ee', coldProviderCatalog: true });
  const { fetchSessionById } = await import('@/session/transport/http/sessionsHttp');
  const sessionRead = vi.mocked(fetchSessionById);
  const readPlainSession = sessionRead.getMockImplementation();
  const requester = fixture.requester;
  if (!readPlainSession || !requester) throw new Error('Expected requester and Home transport');
  // The guest's sign-in came with their start. Their Session's key and Account key are not with this daemon.
  sessionRead.mockImplementation(async input => {
    const row = await readPlainSession(input);
    return row && { ...row, encryptionMode: 'e2ee' as const, metadata: 'c2VhbGVk', ownerMetadata: { t: 'encrypted', c: 'c2VhbGVk' }, dataEncryptionKey: 'c2VhbGVk' };
  });
  fixture.tracked.scopedSessionRequester = { attribution: requester.bootstrap.attribution, homeServerIdentityId: 'home' };
  const read = async (demand: Readonly<Record<string, unknown>>) => await fixture.dispatch({ kind: 'admitted_facts.read', demand })
    .catch((error: unknown) => ({ dispatcherError: String(error) }));
  const noServers = { mcpServers: {}, mcpServerIdentities: {}, mcpToolApprovalSettings: {} };
  try {
    expect(requester.bootstrap.settingsWithheld).toBe(true);
    expect.soft(await read({ kind: 'selected_mcp' })).toMatchObject({ ok: true, result: { facts: { kind: 'selected_mcp', ...noServers } } });
    expect.soft(await read({ kind: 'selected_run_capabilities', runId: 'guest-run', executionRunOccurrenceId: 'guest-occurrence',
      skills: true, agentId: 'claude', directory: fixture.directory })).toMatchObject({ ok: true, result: { facts: {
      kind: 'selected_run_capabilities', mcp: noServers, skills: { plan: { plan: 'none', items: [] }, indexItems: [] },
    } } });
    // A start that brought no names says nothing.
    expect.soft(notices).toEqual([]);
    // The names the guest's device sent are still known after this daemon restarted, and only the Session says them.
    const { readSessionMarker, writeSessionMarker } = await import('../sessionRegistry');
    const { trackingKey, pid } = fixture.tracked;
    await writeSessionMarker({ trackingKey, pid, happySessionId: 'parent-session', scopedSessionRequester: {
      ...fixture.tracked.scopedSessionRequester!, startValues: { mcp: { servers: [{ id: 'journal', name: 'Journal' }] } } } });
    fixture.tracked.scopedSessionRequester = (await readSessionMarker(trackingKey))!.scopedSessionRequester;
    expect.soft(await read({ kind: 'selected_mcp' })).toMatchObject({ ok: true, result: { facts: { kind: 'selected_mcp', ...noServers } } });
    const notStarted = [{ v: 1, items: [{ kind: 'mcp_server', name: 'Journal', itemId: 'journal', code: 'session_on_others_machine' }] }];
    expect.soft(notices).toEqual(notStarted);
    expect.soft(await read({ kind: 'selected_run_capabilities', runId: 'guest-run', executionRunOccurrenceId: 'guest-occurrence',
      skills: true, agentId: 'claude', directory: fixture.directory })).toMatchObject({ ok: true });
    expect.soft(notices).toEqual(notStarted);
    // Nothing a Run was asked for with goes missing without a word.
    for (const capabilitySelection of [{ skills: { forceIncludeSkillIds: ['happier:happier'] } }, { mcp: { forceIncludeServerIds: ['journal'] } }]) {
      expect.soft(await read({ kind: 'selected_run_capabilities', runId: 'guest-run', executionRunOccurrenceId: 'guest-occurrence',
        skills: true, agentId: 'claude', directory: fixture.directory, capabilitySelection: SessionCapabilitySelectionV1Schema.parse(capabilitySelection) }))
        .toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
    }
    // The start brought no skills, so the Session has none and nothing is missing.
    expect.soft(await read({ kind: 'selected_skills', lifecycle: 'start' })).toMatchObject({ ok: true, result: { facts: {
      kind: 'selected_skills', plan: { plan: 'none', items: [], diagnostics: [] }, indexItems: [] } } });
    // It is told so when the rules couldn't be read, and when a daemon restart lost the files the start brought.
    for (const startValues of [{ skillsIncomplete: true as const }, { skills: [{ skillId: 'library', name: 'release-notes', digest: 'version' }] }]) {
      fixture.tracked.scopedSessionRequester = { attribution: requester.bootstrap.attribution, homeServerIdentityId: 'home', startValues };
      expect.soft(await read({ kind: 'selected_skills', lifecycle: 'start' }))
        .toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
    }

    await fixture.runtime.onChildExited(fixture.tracked.pid, { reason: 'process-exited', code: 1, signal: null });
    expect(await fixture.context.isCurrent()).toBe(false);
  } finally {
    sessionRead.mockImplementation(readPlainSession);
    await fixture.cleanup();
  }
});

it("answers an E2EE guest's Role questions only from the Roles their start brought", async () => {
  // The fixture's Home would answer the installed Account's Role to anybody but the guest.
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId: 'guest',
    requesterEncryption: 'e2ee', coldProviderCatalog: true });
  const requester = fixture.requester;
  if (!requester) throw new Error('Expected the issued requester');
  const inline = (text: string) => [{ kind: 'inline' as const, id: 'inline', scope: 'session' as const, text }];
  const scout = { name: 'Scout', instructions: inline('Look around'), runsAs: { kind: 'background_run' as const, intent: 'task' as const },
    workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true };
  const reviewer = { roleId: 'reviewer', instructionsOverride: inline('Guest review rules') };
  const scoped = { attribution: requester.bootstrap.attribution, homeServerIdentityId: 'home' };
  const read = async (demand: Readonly<Record<string, unknown>>) => await fixture.dispatch({ kind: 'admitted_facts.read', demand });
  try {
    expect(requester.bootstrap.settingsWithheld).toBe(true);
    fixture.tracked.scopedSessionRequester = { ...scoped, startValues: { roles: {
      changes: { status: 'ready', overrides: { reviewer } }, own: { status: 'ready', entries: [{ roleId: 'guest-scout', role: scout }] }, leftOut: [],
    } } };
    expect(await read({ kind: 'role_overrides' })).toMatchObject({ ok: true, result: { facts: {
      kind: 'role_overrides', accountId: 'guest', overrides: { status: 'ready', overrides: { reviewer } } } } });
    expect(await read({ kind: 'role_sources' })).toMatchObject({ ok: true, result: { facts: {
      kind: 'role_sources', inventory: { status: 'ready', entries: [{ roleId: 'guest-scout', role: scout }] } } } });
    // Neither "couldn't be read" nor a start that says nothing counts as a guest without Roles.
    for (const startValues of [undefined, { roles: { changes: { status: 'unavailable' as const }, own: { status: 'unavailable' as const }, leftOut: [] } }]) {
      fixture.tracked.scopedSessionRequester = { ...scoped, ...(startValues ? { startValues } : {}) };
      expect(await read({ kind: 'role_overrides' })).toMatchObject({ ok: true, result: { facts: { overrides: { status: 'unavailable' } } } });
      expect(await read({ kind: 'role_sources' })).toMatchObject({ ok: true, result: { facts: { inventory: { status: 'partial', entries: [] } } } });
    }
  } finally { await fixture.cleanup(); }
});

it("gives an E2EE guest's Session and its Run the skills that came with their start, and reads one for its Agent", async () => {
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId: 'guest', requesterEncryption: 'e2ee', sessionSkills: true });
  const files = [{ path: 'SKILL.md', contentKind: 'utf8' as const,
    contentBase64: Buffer.from('---\nname: release-notes\ndescription: Writes them\n---\nPrivate steps').toString('base64') }];
  const read = async (demand: Readonly<Record<string, unknown>>) => await fixture.dispatch({ kind: 'admitted_facts.read', demand })
    .catch((error: unknown) => ({ dispatcherError: String(error) }));
  const brought = { items: expect.arrayContaining([expect.objectContaining({ skillId: 'library', name: 'release-notes', state: 'delivered' }),
    expect.objectContaining({ skillId: 'deleted', state: 'unavailable', reason: 'content_unreadable' })]) };
  try {
    expect(fixture.requester?.bootstrap.settingsWithheld).toBe(true);
    fixture.tracked.startSkills = { chosen: [{ skillId: 'library', name: 'release-notes', digest: 'version' }, { skillId: 'deleted', name: 'deleted' }],
      contents: new Map([['library', { skillId: 'library', files }]]), incomplete: true };
    expect.soft(await read({ kind: 'selected_run_capabilities', runId: 'guest-run', executionRunOccurrenceId: 'guest-occurrence',
      skills: true, agentId: 'opencode', directory: fixture.directory })).toMatchObject({ ok: true, result: { facts: { skills: { plan: brought } } } });
    // A Session of one person on another's Machine has a process of its own, without a shared host.
    delete fixture.tracked.hostedSession;
    const session = await read({ kind: 'selected_skills', lifecycle: 'start' });
    expect.soft(session).toMatchObject({ ok: true, result: { facts: { kind: 'selected_skills', plan: brought, incomplete: true } } });
    const { items } = AgentRuntimeDaemonServiceResponseV1Schema.parse(session).ok
      ? (session as { result: { facts: { plan: { items: { skillId: string; name: string; digest: string }[] } } } }).result.facts.plan : { items: [] };
    const { skillId, name, digest } = items.find(item => item.skillId === 'library')!;
    expect(await read({ kind: 'selected_skill_body', request: { skillId: 'library' }, item: { skillId, name, digest } })).toMatchObject({
      ok: true, result: { facts: { outcome: { ok: true, result: { skillId: 'library', skillMd: expect.stringContaining('Private steps') } } } } });
    // A Restricted guest's start brings no sign-in, but the same Skills came with it.
    const requester = fixture.requester!;
    const scoped = { attribution: requester.bootstrap.attribution, homeServerIdentityId: 'home' };
    fixture.tracked.scopedSessionRequester = scoped;
    delete fixture.tracked.requesterSessionRuntimeContext;
    expect.soft(await read({ kind: 'selected_skills', lifecycle: 'start' }))
      .toMatchObject({ ok: true, result: { facts: { kind: 'selected_skills', plan: brought, incomplete: true } } });
    expect.soft(await read({ kind: 'selected_skill_body', request: { skillId: 'library' }, item: { skillId, name, digest } })).toMatchObject({
      ok: true, result: { facts: { outcome: { ok: true, result: { skillId: 'library', skillMd: expect.stringContaining('Private steps') } } } } });
    // None came: nothing is missing. Some were named and a daemon restart lost their files: it is told so.
    delete fixture.tracked.startSkills;
    expect.soft(await read({ kind: 'selected_skills', lifecycle: 'start' })).toMatchObject({ ok: true, result: { facts: {
      plan: { plan: 'none', items: [] }, indexItems: [] } } });
    fixture.tracked.scopedSessionRequester = { ...scoped, startValues: { skills: [{ skillId: 'library', name: 'release-notes', digest: 'version' }] } };
    expect.soft(await read({ kind: 'selected_skills', lifecycle: 'start' }))
      .toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
  } finally { await fixture.cleanup(); }
});

it("gives an E2EE guest's Session and its Run the prompts that came with their start, and reports nothing missing when none came", async () => {
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId: 'guest',
    requesterEncryption: 'e2ee', coldProviderCatalog: true });
  const requester = fixture.requester;
  if (!requester) throw new Error('Expected the issued requester');
  const scoped = { attribution: requester.bootstrap.attribution, homeServerIdentityId: 'home' };
  const demands = [{ kind: 'session_prompt_sources', includeProject: false }, { kind: 'session_prompt_sources', includeProject: true },
    { kind: 'prompt_library_sources' }];
  const nothing = { inheritedBlocks: [], sessionBlocks: [], incomplete: false };
  const brought = { inheritedBlocks: ['Answer briefly.'], sessionBlocks: ['Fix the login.'] };
  try {
    expect(requester.bootstrap.settingsWithheld).toBe(true);
    for (const [startValues, sources] of [[undefined, nothing], [{ prompts: brought }, { ...brought, incomplete: false }],
      [{ prompts: { ...brought, incomplete: true as const } }, { ...brought, incomplete: true }]] as const) {
      fixture.tracked.scopedSessionRequester = { ...scoped, ...(startValues ? { startValues: { prompts: {
        ...startValues.prompts, inheritedBlocks: [...startValues.prompts.inheritedBlocks], sessionBlocks: [...startValues.prompts.sessionBlocks] } } } : {}) };
      for (const demand of demands) {
        expect.soft(await fixture.dispatch({ kind: 'admitted_facts.read', demand }), JSON.stringify(demand))
          .toMatchObject({ ok: true, result: { facts: { kind: demand.kind, sources: { status: 'ready', ...sources },
            // The Project's text came with the start too, so nothing of it is reported missing.
            ...(demand.includeProject ? { project: { ok: true, blocks: [], designPrompt: null } } : {}) } } });
      }
      // The start of a Restricted guest brings no sign-in, but their device sealed the same prompts into it.
      const signIn = fixture.tracked.requesterSessionRuntimeContext;
      delete fixture.tracked.requesterSessionRuntimeContext;
      expect.soft(await fixture.dispatch({ kind: 'admitted_facts.read', demand: demands[0] }), 'without a sign-in')
        .toMatchObject({ ok: true, result: { facts: { kind: 'session_prompt_sources', project: null, sources: { status: 'ready', ...sources } } } });
      fixture.tracked.requesterSessionRuntimeContext = signIn;
    }
  } finally { await fixture.cleanup(); }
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
      kind: 'selected_run_capabilities', skills: true, runId: 'attached-skills', agentId: 'opencode', directory: fixture.directory,
      capabilitySelection: { skills: { forceIncludeSkillIds: ['happier:happier'] } },
    } });
    expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { kind: 'admitted_facts', facts: {
      kind: 'selected_run_capabilities', skills: {
        plan: { plan: 'index' }, indexItems: expect.arrayContaining([expect.objectContaining({ skillId: 'happier:happier' })]),
      },
    } } });
    expect(authenticatedPromptReads).toEqual([`Bearer ${requester.bootstrap.credentials.token}`]);
    expect(requester.bootstrap.credentials.token).not.toBe(fixture.credentials.token);
  } finally { await fixture.cleanup(); }
});

it.each(['start', 'reapply'] as const)('prepares selected Skills at protected Session %s without an attached Run', async lifecycle => {
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId: 'guest', sessionSkills: true });
  const requester = fixture.requester;
  const home = vi.mocked(axios.get);
  const homeRead = home.getMockImplementation();
  const { fetchSessionById } = await import('@/session/transport/http/sessionsHttp');
  const sessionRead = vi.mocked(fetchSessionById);
  const readOwnerSession = sessionRead.getMockImplementation();
  if (!requester || !homeRead || !readOwnerSession) throw new Error('Expected requester and Home transport');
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
  let otherPerson = false;
  sessionRead.mockImplementation(async input => {
    const row = await readOwnerSession(input);
    if (!row || input.sessionId !== 'parent-session') return row;
    return { ...row,
      metadata: JSON.stringify({ ...JSON.parse(row.metadata ?? '{}'), skillSelectionV1: {
        v: 1, forceIncludeSkillIds: ['happier:happier'],
        forceExcludeSkillIds: FIRST_PARTY_SKILLS_V1.map(skill => skill.skillId).filter(id => id !== 'happier:happier'),
        excludeNativeSkillNames: [],
      } }),
      ...(otherPerson ? { share: { accessLevel: 'view' as const, canApprovePermissions: false } } : {}),
    };
  });
  try {
    // Placed Sessions can have a private requester even when there is no attached Run host.
    delete fixture.tracked.hostedSession;
    const readSkills = () => fixture.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'selected_skills', lifecycle } });
    let reply: unknown;
    try { reply = await readSkills(); }
    catch (error) { reply = { dispatcherError: String(error) }; }
    expect(reply).toMatchObject({ ok: true, result: { facts: { kind: 'selected_skills', indexItems: [
      expect.objectContaining({ skillId: 'happier:happier' }),
    ] } } });
    expect(promptReaders).toContain(`Bearer ${requester.bootstrap.credentials.token}`);
    expect(promptReaders).not.toContain(`Bearer ${fixture.credentials.token}`);
    await expect(fixture.dispatch({ kind: 'admitted_facts.read', demand: {
      kind: 'selected_run_capabilities', skills: true, runId: 'without-attached-host',
      agentId: 'opencode', directory: fixture.directory,
    } })).resolves.toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
    otherPerson = true;
    await expect(readSkills()).resolves.toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
  } finally {
    home.mockImplementation(homeRead);
    sessionRead.mockImplementation(readOwnerSession);
    await fixture.cleanup();
  }
});

it('opens only a listed non-built-in Skill from a protected Session Action through requester Home after reopening the native Agent in the same Session', async () => {
  const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
  const { SKILL_READ_ACTION_ID_V1 } = await import('@happier-dev/protocol/prompts/library/skills/skillActionIdsV1');
  const { connectSessionMcpClient } = await import('@/mcp/runtime/sessionMcpLocalClient');
  const { REQUESTER_ADMITTED_FACTS_UNAVAILABLE } = await import('@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol');
  const { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
  const { PluginError } = await import('@happier-dev/plugin-sdk');
  const { createPlainSessionFixture } = await import('@/testkit/backends/sessionFixtures');
  const { artifactListResponse, artifactReadResponse } = await import('@/testkit/http/artifactHome');
  const { ArtifactReadBatchInputV1Schema } = await import('@happier-dev/protocol/artifacts/artifactAccessV1');
  const { readHostedSessionScope, runInHostedSessionScope } = await import('@/agent/runtime/lifecycle/hostedSessionScope');
  const { projectSessionHostRequesterSettings, readSessionHostRequesterSettingsContext } = await import('@/agent/runtime/lifecycle/sessionHostRequesterSettings');
  const { createRequesterMcpSessionTransport } = await import('@/agent/runtime/session/loop/requesterAccountMcpSession.composed.testkit');
  const { startMcpRequesterParent } = await import('@/agent/runtime/session/loop/runHostSessionRuntime.mcpRequester.composed.testkit');
  const { bindRequesterSessionCredentialScope } = await import('@/persistence');
  const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId: 'guest', sessionSkills: 'native_mcp' });
  const readHome = vi.mocked(axios.get);
  const originalRead = readHome.getMockImplementation();
  const postHome = vi.mocked(axios.post);
  const originalPost = postHome.getMockImplementation();
  try {
    const requester = fixture.requester;
    if (!requester || !originalRead || !originalPost) throw new Error('Expected admitted requester and Home transport');
    const { attribution, credentials, serverHttpBaseUrl, homeServerIdentityId } = requester.bootstrap;
    const sessionId = fixture.context.sessionId;
    const backendTarget = { kind: 'agent', identity: { pluginId: 'acme.managed-run', localId: 'agent' } } as const;
    const projection = projectSessionHostRequesterSettings({ accountId: attribution.accountId,
      serverId: attribution.serverId, sessionId, homeServerIdentityId, versionFloor: 0 }, requester.readAccountSettingsSnapshot(), backendTarget);
    const sessionCredentials = bindRequesterSessionCredentialScope({ ...credentials }, {
      serverId: attribution.serverId, serverHttpBaseUrl,
      requesterSession: { sessionId, homeServerIdentityId, attribution,
        machineAdmission: { custodianAccountId: 'account', role: 'use' } },
    });
    const skillId = 'selected-library-skill';
    const skillMd = '---\nname: requester-review\ndescription: Review changes\n---\nGuest instructions';
    const body = { v: 1, createdAtMs: 1, updatedAtMs: 1, entries: [
      { path: 'SKILL.md', contentKind: 'utf8', contentBase64: Buffer.from(skillMd).toString('base64') },
      { path: 'references/note.bin', contentKind: 'binary', contentBase64: 'AAEC/w==', unixMode: 0o755 },
    ] };
    const artifact = { id: skillId, ownerAccountId: attribution.accountId, access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
      header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_bundle.v2', title: 'Private Skill', bundleSchemaId: 'skills.skill_md_v1' }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(body) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    const unlisted = { ...artifact, id: 'not-listed' };
    const readArtifact = (id: string) => [artifact, unlisted].find(row => row.id === id) ?? null;
    const expectedHome = new URL(serverHttpBaseUrl).origin;
    const expectedBearer = `Bearer ${credentials.token}`;
    const artifactBodyReads: string[] = [];
    expect(credentials.token).not.toBe(fixture.credentials.token);
    postHome.mockImplementation(async (url: string, input, config) => {
      const { origin, pathname } = new URL(url);
      if (pathname === '/v1/artifacts/read') {
        expect(origin).toBe(expectedHome);
        expect(config?.headers?.Authorization).toBe(expectedBearer);
        const bodyRequest = ArtifactReadBatchInputV1Schema.safeParse(input);
        if (bodyRequest.success) artifactBodyReads.push(...bodyRequest.data.artifactIds);
        return artifactReadResponse(input, readArtifact);
      }
      return await originalPost(url, input, config);
    });
    readHome.mockImplementation(async (url: string, config) => {
      const { origin, pathname: path } = new URL(url);
      if (path === '/v1/account/entity-rows/prompt-library') {
        expect(origin).toBe(expectedHome);
        expect(config?.headers?.Authorization).toBe(expectedBearer);
        return { status: 200, data: { status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
          key, revision: 1, content: { t: 'plain', v: key === 'skill-rules' ? { key, value: { v: 1, rules: [{
            id: 'guest-skill', skillId, target: { t: 'allMachines' }, enabled: true, createdAt: 1, updatedAt: 1,
          }] } } : emptyPromptLibraryRecordV1(key) },
        })) } };
      }
      if (path === '/v1/artifacts') {
        expect(origin).toBe(expectedHome);
        expect(config?.headers?.Authorization).toBe(expectedBearer);
        return { status: 200, data: artifactListResponse(url, [artifact, unlisted]) };
      }
      if (path.startsWith('/v1/artifacts/')) {
        expect(origin).toBe(expectedHome);
        expect(config?.headers?.Authorization).toBe(expectedBearer);
        const id = decodeURIComponent(path.slice('/v1/artifacts/'.length));
        artifactBodyReads.push(id);
        const row = readArtifact(id);
        return { status: row ? 200 : 404, data: row };
      }
      return await originalRead(url, config);
    });
    let bodyWithheld = false;
    const bodyReads: string[] = [];
    const preparedSkillIds: string[] = [];
    const transport = await createAttachedManagedRunControlTransport(fixture, {
      afterDispatch: (request, response) => {
        if (request.operation.kind === 'admitted_facts.read' && request.operation.demand.kind === 'selected_skill_body') {
          bodyReads.push(request.operation.demand.item.skillId);
        }
        if (response.ok && response.result.kind === 'admitted_facts' && response.result.facts.kind === 'selected_skills') {
          preparedSkillIds.push(...response.result.facts.indexItems.map(item => item.skillId));
        }
      },
    });
    try {
      await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => runInHostedSessionScope({}, async () => {
        readHostedSessionScope()!.protectedRequesterLaunch = { projection };
        const { session, api } = await createRequesterMcpSessionTransport({ credentials: sessionCredentials, sessionId,
          serverId: attribution.serverId, serverHttpBaseUrl, happyHomeDir: fixture.directory });
        const parent = await startMcpRequesterParent({ credentials: sessionCredentials, api, session,
          sessionRow: createPlainSessionFixture({ id: sessionId, metadata: session.getMetadataSnapshot()! }),
          machineId: attribution.machineId, backendTarget, nativeParentSelection: true,
          pluginRuntimeRegistryLease: fixture.fixture.lease,
          accountSettingsContext: readSessionHostRequesterSettingsContext(projection),
          agentConfig: { flavor: 'skill-reader', policyAgentId: fixture.fixture.agentId, backendDisplayName: 'Skill reader',
            providerName: 'Skill reader', uiLogPrefix: '[Skill reader]', waitingForCommandLabel: 'Skill reader', agentMessageType: 'skill-reader' },
          daemonTurnContributionsBridge: {
            // Bridge only the process boundary. The real daemon dispatches both Skill preparation and the body read.
            readAdmittedFacts: async (demand, signal) => {
              if (bodyWithheld && demand.kind === 'selected_skill_body') {
                throw new PluginError({ code: REQUESTER_ADMITTED_FACTS_UNAVAILABLE, message: 'Requester Session Skills are unavailable' });
              }
              const response = await dispatchCurrentAgentRuntimeDaemonServiceRequest({ authority: transport.authority, timeoutMs: null, signal,
                createRequest: token => ({ v: 1, context: { token, sessionId }, operation: { kind: 'admitted_facts.read', demand } }) });
              if (!response.ok) throw new PluginError({ ...response.error });
              if (response.result.kind !== 'admitted_facts') throw new Error('Expected admitted facts');
              return response.result.facts;
            },
            resolvePrompt: async () => ({ kind: 'prompt', promptAssetBlocks: [], toolPromptContributions: [] }),
            resolveAgentComposition: async () => ({ kind: 'composition', managedPluginIds: [], selectedTools: [], selectedToolBindings: [], promptAssetBlocks: [], toolPromptContributions: [], additionalInstructions: [] }),
            resolveComposerReference: async () => { throw new Error('Unexpected composer reference'); },
            resolveComposerAttachment: async () => { throw new Error('Unexpected composer attachment'); },
            afterComposerAttachmentMessageAccepted: async () => undefined,
            transformAgentContext: async ({ payload }) => payload,
            transformSessionInput: async ({ payload }) => payload,
            transformAgentRequest: async ({ payload }) => payload,
          },
        });
        try {
          const readSkill = (args: unknown) => parent.mcpSession.rpcHandlerManager.invokeLocal(
            SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1, { toolName: 'skills_read', args });
          expect(preparedSkillIds).toContain(skillId);
          expect(parent.readProviderSessions()).toEqual([{ sessionId, disposed: false }]);
          await parent.submitNativePrompt('Open the selected review Skill.');
          const [providerInput] = parent.readProviderInputs();
          if (!providerInput) throw new Error('Expected the Skill reader input to reach the provider');
          await vi.waitFor(() => expect(parent.mcpSession.getActiveTurnAdmissionWitness?.()).toMatchObject({
            turnId: providerInput.delivery.turnId,
          }), { timeout: 15_000 });
          const beforeBody = artifactBodyReads.length;
          const selected = await readSkill({ sessionId, name: 'requester-review', file: 'references/note.bin' });
          expect(selected, JSON.stringify(selected)).toMatchObject({ ok: true, result: { skillId, skillMd,
            file: { contentBase64: 'AAEC/w==', unixMode: 0o755 } } });
          await expect(readSkill({ sessionId, skillId: 'not-listed' })).resolves.toMatchObject({ ok: false, errorCode: 'not_found' });
          await expect(readSkill({ sessionId: 'different-session', skillId })).resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
          expect(bodyReads).toEqual([skillId]);
          expect(artifactBodyReads.slice(beforeBody)).toEqual([skillId]);

          const mcpContext = parent.parent.sessionMcpContext;
          const toolName = getActionSpec(SKILL_READ_ACTION_ID_V1).bindings?.mcpToolName;
          if (!mcpContext || !toolName) throw new Error('Missing native Session Skill tool');
          const { client, close } = await connectSessionMcpClient(mcpContext);
          try {
            expect((await client.listTools()).tools.map(tool => tool.name)).toContain(toolName);
            const callNativeSkill = async (id: string) => {
              const result = await client.callTool({ name: toolName, arguments: { skillId: id } });
              const content = Array.isArray(result.content) ? result.content[0] : undefined;
              if (!content || content.type !== 'text') throw new Error('Expected the Skill tool result');
              return JSON.parse(content.text);
            };
            await expect(callNativeSkill(skillId)).resolves.toMatchObject({ skillId, skillMd });
            await expect(callNativeSkill('not-listed')).resolves.toMatchObject({ errorCode: 'not_found' });
            bodyWithheld = true;
            await expect.soft(callNativeSkill(skillId)).resolves.toMatchObject({ errorCode: REQUESTER_ADMITTED_FACTS_UNAVAILABLE });
          } finally {
            bodyWithheld = false;
            await close();
          }

          parent.completeCurrentTurn();
          await vi.waitFor(() => expect(parent.mcpSession.getActiveTurnAdmissionWitness?.()).toBeNull(), { timeout: 15_000 });
          await parent.reopenNativeAgent();
          expect(parent.readProviderSessions()).toEqual([
            { sessionId, disposed: true },
            { sessionId, disposed: false },
          ]);
          await expect(readSkill({ sessionId, skillId })).resolves.toMatchObject({
            ok: false, errorCode: 'target_unavailable', details: { diagnostic: { reason: 'turn_witness_absent' } },
          });
          expect(bodyReads).toEqual([skillId, skillId]);
          expect(artifactBodyReads.slice(beforeBody)).toEqual([skillId, skillId]);

          await parent.submitNativePrompt('Read the selected Skill with the reopened Agent.');
          const [, successorInput] = parent.readProviderInputs();
          if (!successorInput) throw new Error('Expected the next input to reach the reopened provider');
          expect(successorInput.delivery.turnId).not.toBe(providerInput.delivery.turnId);
          await vi.waitFor(() => expect(parent.mcpSession.getActiveTurnAdmissionWitness?.()).toMatchObject({
            turnId: successorInput.delivery.turnId,
          }), { timeout: 15_000 });
          await expect(readSkill({ sessionId, name: 'requester-review', file: 'references/note.bin' })).resolves.toMatchObject({
            ok: true, result: { skillId, skillMd, file: { contentBase64: 'AAEC/w==', unixMode: 0o755 } },
          });
          await expect(readSkill({ sessionId, skillId: unlisted.id })).resolves.toMatchObject({ ok: false, errorCode: 'not_found' });
          await expect(readSkill({ sessionId: 'different-session', skillId })).resolves.toMatchObject({
            ok: false, errorCode: 'target_unavailable',
          });
          expect(bodyReads).toEqual([skillId, skillId, skillId]);
          expect(artifactBodyReads.slice(beforeBody)).toEqual([skillId, skillId, skillId]);
        } finally { await parent.stop(); }
      }));
    } finally { await transport.cleanup(); }
  } finally {
    if (originalRead) readHome.mockImplementation(originalRead);
    if (originalPost) postHome.mockImplementation(originalPost);
    await fixture.cleanup();
  }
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
      kind: 'selected_run_capabilities', skills: true, runId: 'attached-claude-skills', agentId: 'claude', directory: fixture.directory,
      capabilitySelection: { skills: { forceIncludeSkillIds: ['happier:happier'] } },
    } });
    expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { kind: 'admitted_facts', facts: {
      kind: 'selected_run_capabilities', skills: { plan: { plan: 'session_dir' }, delivery: {
        items: expect.arrayContaining([expect.objectContaining({ skillId: 'happier:happier' })]),
      } },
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
      const capabilitySelection = SessionCapabilitySelectionV1Schema.parse({ skills: { forceIncludeSkillIds: ['happier:happier'] } });
      const readSkills = (runId: string) => dispatchCurrentAgentRuntimeDaemonServiceRequest({ authority: transport.authority,
        createRequest: token => ({ v: 1, context: { token, sessionId: transport.authority.sessionId },
          operation: { kind: 'admitted_facts.read', demand: { kind: 'selected_run_capabilities', skills: true, runId, agentId: 'claude',
            directory: fixture.directory, capabilitySelection,
          } },
        }),
      });
      const control = await readSkills('skills-control');
      expect(control, JSON.stringify(control)).toMatchObject({ ok: true, result: { facts: { skills: { delivery: {
        items: expect.arrayContaining([expect.objectContaining({ skillId: 'happier:happier' })]),
      } } } } });
      const ownerDirectory = join(fixture.fixture.happyHomeDir, 'skills', 'scopes', 'default', 'sessions', transport.authority.sessionId, 'runs');
      await mkdir(ownerDirectory, { recursive: true });
      const obstruction = join(ownerDirectory, 'skills-retry');
      await writeFile(obstruction, '', { flag: 'wx' });
      const refused = await readSkills('skills-retry');
      expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, error: { code: 'materialize_failed', failureCause: { errorCode: 'materialize_failed' } } });
      await rm(obstruction, { force: true });
      await expect(readSkills('skills-retry')).resolves.toMatchObject({ ok: true, result: { facts: { skills: { delivery: {
        items: expect.arrayContaining([expect.objectContaining({ skillId: 'happier:happier' })]),
      } } } } });
      await requester.dispose();
      await expect(readSkills('skills-retry')).resolves.toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
    } finally { await transport.cleanup(); }
  } finally { await fixture.cleanup(); }
});

it('retires each attached selected MCP preparation by its private lease without retiring a sibling or replacement', async () => {
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true });
  const demand = (runId: string, executionRunOccurrenceId: string) => ({ kind: 'selected_run_capabilities' as const, skills: false,
    runId, executionRunOccurrenceId, agentId: 'opencode', directory: fixture.directory,
    capabilitySelection: { mcp: { forceIncludeServerIds: [] } } });
  const read = async (runId: string, executionRunOccurrenceId: string) => {
    const response = await fixture.dispatch({ kind: 'admitted_facts.read', demand: demand(runId, executionRunOccurrenceId) });
    expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { kind: 'admitted_facts', facts: {
      kind: 'selected_run_capabilities', mcp: { preparationId: expect.any(String) },
    } } });
    if (!response.ok || response.result.kind !== 'admitted_facts' || response.result.facts.kind !== 'selected_run_capabilities' || !response.result.facts.mcp) {
      throw new Error('Expected selected MCP facts');
    }
    const { preparationId } = response.result.facts.mcp;
    if (typeof preparationId !== 'string') throw new Error('Expected selected MCP preparation ID');
    return preparationId;
  };
  const release = async (runId: string, preparationId: string) => await fixture.dispatch({
    kind: 'admitted_facts.release', demand: { kind: 'selected_mcp', runId, preparationId },
  });
  try {
    const older = await read('attached-replaced', 'attached-occurrence-old');
    const sibling = await read('attached-sibling', 'attached-occurrence-sibling');
    const replacement = await read('attached-replaced', 'attached-occurrence-replacement');
    expect(replacement).not.toBe(older);

    await expect(release('attached-replaced', older)).resolves.toMatchObject({
      ok: true, result: { kind: 'admitted_facts.released' },
    });
    await expect(release('attached-replaced', older)).resolves.toMatchObject({
      ok: false, error: { code: 'requester_admitted_facts_unavailable' },
    });
    await expect(release('attached-sibling', sibling)).resolves.toMatchObject({
      ok: true, result: { kind: 'admitted_facts.released' },
    });
    // The older binding may finish after its replacement. Its exact lease must
    // not take the replacement's daemon relay or registry lease with it.
    await expect(release('attached-replaced', replacement)).resolves.toMatchObject({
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
    // Their sign-in is gone, so this is a refusal and nothing to try again.
    await expect(send()).resolves.toMatchObject({ status: 403, ok: false });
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
      overrides: {
        status: 'ready',
        overrides: {
          reviewer: {
            roleId: 'reviewer',
            instructionsOverride: [{ id: 'inline', kind: 'inline', scope: 'session', text: role.instructions }],
          },
        },
      },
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
