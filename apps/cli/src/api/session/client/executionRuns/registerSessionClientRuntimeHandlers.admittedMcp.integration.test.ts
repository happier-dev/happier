import { expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { SessionCapabilitySelectionV1Schema } from '@happier-dev/protocol';
import { createRunScopedExecutionPermissionHandler } from '@/agent/executionRuns/policy/runScopedExecutionPermissionHandler';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { createMcpPermissionChoices } from '@/mcp/runtime/mcpPermissionChoices';
import { createEmptyBackendExecutionSurfaces, type NativeAgentSessionInteractionHostBinding } from '@/agent/runtime/registry/engineRegistryTypes';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { createMutableApiSessionClientFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createNativeSessionBoundary } from '@/agent/runtime/bridges/executionRun/testkit/nativeSessionContext';
import { projectEngineRuntimeContributionFromAgent } from '@/agent/runtime/registry/engineRegistry/contributions';
import { resolveBackendRuntimeOwner } from '@/agent/runtime/registry/engineRegistry/runtimeOwnerResolution';
import { resolveBackendRuntimeCore } from '@/agent/runtime/registry/engineRegistry/runtimeCore';
import { hostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { SessionRuntimeConfiguration } from '@/configuration/sessionRuntimeConfiguration';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import type { AccountSettingsSnapshotResolver } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createAttachedManagedRunControlTransport, createAttachedManagedRunFixture } from '@/daemon/startup/startDaemonSessionControlRuntime.accountManagedRun.testkit';
import axios from 'axios';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { callSessionMcpTool } from '@/cli/commands/toolsSessionMcp';
import { dispatchCurrentAgentRuntimeDaemonServiceRequest } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { formatMcpToolWireNameV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { registerSessionClientRuntimeHandlers } from './registerSessionClientRuntimeHandlers';

it('composes daemon-admitted selected MCP for an attached protected Run and retires only its preparation', async () => {
  const sessionId = 'parent-session';
  const runId = 'protected-attached-run';
  const ensureRequesterSettings = vi.fn();
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId: 'guest',
    includeBundledDeclarations: true, onEnsureRequesterSettingsCurrent: ensureRequesterSettings });
  const requester = fixture.requester;
  if (!requester) throw new Error('Expected actual issued requester');
  const home = vi.mocked(axios.get);
  const homeRead = home.getMockImplementation();
  const homePost = vi.mocked(axios.post);
  const homeWrite = homePost.getMockImplementation();
  if (!homeRead || !homeWrite) throw new Error('Expected requester Home boundary');
  const skillId = 'guest-review-skill';
  const skillMd = '---\nname: guest-review\ndescription: Check the release.\n---\nOnly the admitted requester can open these instructions.';
  const guestAuthorization = `Bearer ${requester.bootstrap.credentials.token}`;
  const artifactFor = (id: string, ownerAccountId: string, markdown: string) => ({ id, ownerAccountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
    header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_bundle.v2', title: id, bundleSchemaId: 'skills.skill_md_v1' }),
    body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, createdAtMs: 1, updatedAtMs: 1, entries: [
      { path: 'SKILL.md', contentKind: 'utf8', contentBase64: Buffer.from(markdown).toString('base64') },
    ] }) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
  const artifact = artifactFor(skillId, 'guest', skillMd);
  // The Session's checkout is in `guest-project` for the guest and in `owner-project` for the installed Account.
  const projectSkills = [['guest-parent', 'guest-project'], ['guest-chosen', 'guest-chosen-project'],
    ['owner-parent', 'owner-project'], ['owner-chosen', 'guest-chosen-project']] as const;
  const projectArtifacts = projectSkills.map(([id]) => artifactFor(id, id.split('-')[0]!,
    `---\nname: ${id}\ndescription: ${id} instructions\n---\n${id}`));
  const artifactsOf = (actor: string) => [artifact, ...projectArtifacts]
    .filter(row => row.ownerAccountId === (actor === guestAuthorization ? 'guest' : 'owner'));
  const skillReaders: string[] = [];
  const skillUsageWrites: Array<{ actor: string; input: unknown }> = [];
  const promptReaders: string[] = [];
  const journalServerId = 'release-journal';
  const journalServerName = 'release_journal';
  const journalTool = formatMcpToolWireNameV1(journalServerName, 'read_journal');
  const journalCatalog = McpServerCatalogV1Schema.parse({ v: 1, servers: [{
    id: journalServerId, name: journalServerName, transport: 'http', env: {}, createdAt: 1, updatedAt: 1,
    remote: { url: 'https://tools.example.test/mcp', headers: {} }, tools: { default: 'ask', overrides: {} },
  }], bindings: [] });
  const projectReaders = new Set<string>();
  homePost.mockImplementation(async (url: string, input, config) => {
    const { pathname } = new URL(url);
    if (pathname === `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/skill-usage`) {
      skillUsageWrites.push({ actor: String(config?.headers?.Authorization ?? ''), input });
      return { status: 200, data: { status: 'updated', revision: 2, cursor: 1 } };
    }
    if (pathname.startsWith(PROJECT_ACCOUNT_ROWS_ROUTE_V1)) {
      const actor = String(config?.headers?.Authorization ?? '');
      projectReaders.add(actor);
      const serverId = Reflect.get(input ?? {}, 'serverId') ?? 'home';
      const person = actor === guestAuthorization ? 'guest' : 'owner';
      return projectAccountRowsReadHttpResponse([createPlainProjectAccountRefRow({
        id: `${person}-checkout`, serverId, machineId: fixture.fixture.machineId, rootPath: fixture.directory,
        projectKey: `${person}-project`, createdAtMs: 1,
      }), createPlainProjectAccountRefRow({
        id: `${person}-other-checkout`, serverId, machineId: fixture.fixture.machineId, rootPath: `${fixture.directory}-other`,
        projectKey: 'guest-chosen-project', createdAtMs: 1,
      })], url, input);
    }
    if (pathname !== '/v1/artifacts/read') return await homeWrite(url, input, config);
    const actor = String(config?.headers?.Authorization ?? '');
    skillReaders.push(actor);
    const requested: readonly string[] = Reflect.get(input ?? {}, 'artifactIds') ?? [];
    return { status: 200, data: { items: requested.map(artifactId => {
      const found = artifactsOf(actor).find(row => row.id === artifactId);
      return found ? { artifactId, ok: true, artifact: found, recipientCensus: null }
        : { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
    }) } };
  });
  const sessionReads: string[] = [];
  let sessionAvailable = true;
  const sessionDetail = V2SessionByIdResponseSchema.parse({ session: createSessionRecordFixture({
    id: sessionId, encryptionMode: 'plain', metadata: JSON.stringify({ machineId: fixture.fixture.machineId }), share: null,
  }) });
  home.mockImplementation(async (url: string, config) => {
    const { pathname } = new URL(url);
    if (pathname === `/v2/sessions/${sessionId}`) {
      sessionReads.push(String(config?.headers?.Authorization ?? ''));
      return sessionAvailable ? { status: 200, data: sessionDetail } : { status: 404, data: { error: 'session_not_found' } };
    }
    if (pathname === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
      expect(config?.headers?.Authorization).toBe(guestAuthorization);
      return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: journalCatalog } } };
    }
    if (pathname.startsWith('/v1/artifacts/')) {
      const actor = String(config?.headers?.Authorization ?? '');
      skillReaders.push(actor);
      const found = artifactsOf(actor).find(row => pathname === `/v1/artifacts/${row.id}`);
      return found ? { status: 200, data: found } : { status: 404, data: {} };
    }
    if (pathname === '/v1/account/entity-rows/prompt-library') {
      const actor = String(config?.headers?.Authorization ?? '');
      promptReaders.push(actor);
      const person = actor === guestAuthorization ? 'guest' : 'owner';
      return { status: 200, data: { status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
        key, revision: 1, content: { t: 'plain', v: key === 'skill-rules' ? { key, value: { v: 1,
          rules: projectSkills.filter(([id]) => id.startsWith(person)).map(([id, projectKey]) => ({
            id, skillId: id, target: { t: 'project', projectKey }, enabled: true, createdAt: 1, updatedAt: 1 })),
        } } : emptyPromptLibraryRecordV1(key) },
      })) } };
    }
    return await homeRead(url, config);
  });
  const transport = await createAttachedManagedRunControlTransport(fixture);
  const token = fixture.credentials.token;
  const metadata = createTestMetadata({ path: fixture.directory, machineId: fixture.fixture.machineId });
  const readDemands: unknown[] = [];
  const releasedDemands: Parameters<NonNullable<AccountSettingsSnapshotResolver['releaseAdmittedFacts']>>[0][] = [];
  const readAdmittedFacts: NonNullable<AccountSettingsSnapshotResolver['readAdmittedFacts']> = async (demand, signal) => {
    readDemands.push(demand);
    const response = await dispatchCurrentAgentRuntimeDaemonServiceRequest({ authority: transport.authority, signal,
      createRequest: token => ({ v: 1, context: { token, sessionId },
        operation: { kind: 'admitted_facts.read', demand },
      }),
    });
    if (!response.ok) throw new PluginError({ ...response.error, message: `${response.error.code}: ${response.error.message}` });
    if (response.result.kind !== 'admitted_facts' || response.result.facts.kind !== demand.kind) {
      throw new PluginError({ code: 'requester_admitted_facts_unavailable', message: 'Requester Session facts are unavailable' });
    }
    return response.result.facts;
  };
  const releaseAdmittedFacts: NonNullable<AccountSettingsSnapshotResolver['releaseAdmittedFacts']> = async (demand, signal) => {
    releasedDemands.push(demand);
    const response = await dispatchCurrentAgentRuntimeDaemonServiceRequest({ authority: transport.authority, signal,
      createRequest: token => ({ v: 1, context: { token, sessionId },
        operation: { kind: 'admitted_facts.release', demand },
      }),
    });
    if (!response.ok) throw new PluginError(response.error);
    if (response.result.kind !== 'admitted_facts.released') {
      throw new PluginError({ code: 'requester_admitted_facts_unavailable', message: 'Requester Session facts are unavailable' });
    }
  };
  const privateSettingsRead = vi.fn(async (): Promise<never> => {
    throw new Error('Protected attached MCP must not reopen requester settings');
  });
  const protectedResolver: AccountSettingsSnapshotResolver = Object.assign(privateSettingsRead,
    { readAdmittedFacts, releaseAdmittedFacts });
  let host: NativeAgentSessionInteractionHostBinding | undefined;
  const session = createMutableApiSessionClientFixture({ sessionId, metadata, overrides: {
    setExecutionRunWorkerUpdateSource: source => {
      host = Reflect.get(source, 'sessionInteractionHost') as NativeAgentSessionInteractionHostBinding;
    },
    readDaemonPluginToolCatalog: async () => [],
  } });
  const environment = { ...process.env };
  const permissions = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Protected Run fixture]' });
  const registration = hostedSessionScope.run({
    environment, runtimeConfiguration: new SessionRuntimeConfiguration(environment),
    startupStop: new AbortController(), termination: undefined, sessionId,
    protectedRequesterLaunch: { projection: { accountId: requester.bootstrap.attribution.accountId,
      serverId: 'home', sessionId, versionFloor: 0 } },
  }, () => registerSessionClientRuntimeHandlers({
    rpcHandlerManager: session.rpcHandlerManager,
    token,
    serverId: 'home',
    serverUrl: 'https://home.test',
    session,
    sessionRuntimeControls: { resolveAccountSettingsSnapshot: protectedResolver, readPermissionHandler: () => permissions },
    readOwnerAccountCredentials: async () => fixture.credentials,
    metadataPath: fixture.directory,
    metadata,
    sessionId,
    getSessionMetadata: () => metadata,
    enqueueSessionUserMessage: async () => { throw new Error('Unexpected transcript write'); },
    enqueueUserTextMessageCommitted: async () => { throw new Error('Unexpected transcript write'); },
    enqueueAgentMessageCommitted: async () => { throw new Error('Unexpected transcript write'); },
    enqueueVoiceAgentTranscriptTurnCommitted: async () => { throw new Error('Unexpected transcript write'); },
    sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
    getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
    persistVoiceAgentRunMetadataFromPublicRun: () => {},
    socketEmitExecutionRunUpdated: () => {},
  }));
  const agentId = 'opencode';
  const agent = readAgentCatalogSnapshot({ agentId }).agentDefinitionsById.get(agentId);
  if (!agent?.catalogEntry) throw new Error('Missing bundled OpenCode catalog entry');
  const lifetime = new AbortController();
  const witness = { inputId: 'protected-input', turnId: 'protected-turn', userMessageSeq: null, userMessageSeqs: [] };
  const capabilitySelection = SessionCapabilitySelectionV1Schema.parse({
    mcp: { forceIncludeServerIds: [journalServerId] }, skills: { forceIncludeSkillIds: [skillId] },
  });
  const requestFor = (candidateRunId: string, signal: AbortSignal, selection = capabilitySelection) => ({
    runId: candidateRunId,
    agentId,
    agentCatalogEntry: agent.catalogEntry,
    requesterAccountId: requester.bootstrap.attribution.accountId,
    workDepth: 0,
    cwd: fixture.directory,
    capabilitySelection: selection,
    signal,
    isCurrent: () => !signal.aborted,
    getPermissionMode: () => 'default',
    readActiveTurnAdmissionWitness: () => witness,
    readCurrentRunOccurrence: (id: string) => id === candidateRunId
      ? { runId: candidateRunId, occurrenceId: 'protected-occurrence', sidechainId: 'protected-sidechain', runtimeLifetimeSignal: signal,
        isCurrent: () => !signal.aborted, readActiveTurnAdmissionWitness: () => witness }
      : null,
  });
  try {
    if (!host?.composeRunToolBinding) throw new Error('Missing production Run tool composer');
    const request = requestFor(runId, lifetime.signal);
    sessionReads.length = 0;
    ensureRequesterSettings.mockClear();
    const binding = await host.composeRunToolBinding(request);
    expect.soft(readDemands, 'private daemon capability calls per attached Run').toHaveLength(1);
    expect.soft(ensureRequesterSettings, 'requester settings admissions per attached Run').toHaveBeenCalledOnce();
    // MCP and skills for one Run share the Session source its MCP preparation admitted.
    expect(sessionReads).toEqual([guestAuthorization]);
    const relay = binding.sessionMcpContext;
    try {
      expect(readDemands).toEqual([
        { kind: 'selected_run_capabilities', runId, executionRunOccurrenceId: 'protected-occurrence', skills: true,
          agentId, directory: fixture.directory, capabilitySelection },
      ]);
      expect(privateSettingsRead).not.toHaveBeenCalled();
      expect(binding.skillIndex).toContain('guest-review');
      // The Run keeps the requester's Project, read with the requester's own credential.
      expect(binding.inheritedProject).toMatchObject({ projectKey: 'guest-project' });
      expect([...projectReaders]).toEqual([guestAuthorization]);
      expect(promptReaders).toEqual([guestAuthorization]);
      expect(requester.bootstrap.credentials.token).not.toBe(fixture.credentials.token);
      expect(binding.mcpServers).toHaveProperty(journalServerName);
      const runPermission = createRunScopedExecutionPermissionHandler({
        runId, controllerOccurrenceId: 'protected-occurrence', handler: permissions,
        toolPolicy: { permissionMode: 'read-only' },
        mcpToolPolicy: { permissionMode: 'read-only', readContext: () => binding.getMcpToolContext?.() ?? null },
        readInteractionMode: () => 'deterministic',
      });
      // The native provider may reach the installed relay. The relay owns selected-tool approval.
      const nativeChoices = createMcpPermissionChoices('mcp.tool', null);
      expect(runPermission.handler.getImmediateDecision?.('journal-control', journalTool, {}, { nativeChoices }))
        .toMatchObject({ decision: 'approved', nativeChoice: { requirementId: nativeChoices.requirementId } });
      await runPermission.dispose('Native relay decision observed');
      if (!relay) throw new Error('Expected a real Run relay');
      const accountReadsBeforeToolCall = skillReaders.length;
      const readBody = (sessionContext: NonNullable<typeof relay>, skillId: string) =>
        callSessionMcpTool({ source: 'happier', toolName: 'skills_read', args: { skillId }, sessionContext });
      const selectedBody = await readBody(relay, skillId);
      expect(selectedBody, JSON.stringify(selectedBody)).toMatchObject({ ok: true, result: { skillId, skillMd } });
      expect(skillReaders.slice(accountReadsBeforeToolCall)).toEqual([guestAuthorization]);
      const accountReadsAfterSelectedToolCall = skillReaders.length;
      await expect(readBody(relay, 'happier:workflows')).resolves.toMatchObject({ ok: false, errorCode: 'not_found' });
      const siblingLifetime = new AbortController();
      const sibling = await host.composeRunToolBinding(requestFor('protected-sibling-run', siblingLifetime.signal, SessionCapabilitySelectionV1Schema.parse({
        ...capabilitySelection, skills: { forceIncludeSkillIds: ['happier:hatch-pet'], forceExcludeSkillIds: [skillId, 'guest-parent'] },
      })));
      try {
        if (!sibling.sessionMcpContext) throw new Error('Expected sibling relay');
        await expect(readBody(sibling.sessionMcpContext, skillId)).resolves.toMatchObject({ ok: false, errorCode: 'not_found' });
      } finally {
        siblingLifetime.abort();
        await sibling.dispose();
      }
      expect(skillReaders).toHaveLength(accountReadsAfterSelectedToolCall);
    } finally {
      lifetime.abort();
      await binding.dispose();
    }
    if (!relay) throw new Error('Expected the retired relay address');
    const readsBeforeRetiredRelay = skillReaders.length;
    await expect(callSessionMcpTool({ source: 'happier', toolName: 'skills_read', args: { skillId },
      sessionContext: relay })).resolves.toMatchObject({ ok: false, errorCode: 'mcp_socket_access_unavailable' });
    expect(skillReaders).toHaveLength(readsBeforeRetiredRelay);
    const retired = releasedDemands.find(demand => demand.runId === runId);
    expect(retired).toMatchObject({ kind: 'selected_mcp', runId, preparationId: expect.any(String) });
    if (!retired) throw new Error('Expected exact preparation release');
    await expect(releaseAdmittedFacts(retired))
      .rejects.toMatchObject({ code: 'requester_admitted_facts_unavailable' });
    await expect(fixture.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'session_home' } }))
      .resolves.toMatchObject({ ok: true, result: { kind: 'admitted_facts' } });
    // A Run started with another Project than its Session's. The Run record hands the same choices to each open.
    const projectContext = { projectRef: { serverId: 'home', projectKey: 'guest-chosen-project' } };
    for (const open of ['first', 'reopened']) {
      const openLifetime = new AbortController();
      const opened = await host.composeRunToolBinding({ ...requestFor('protected-chosen-run', openLifetime.signal), projectContext });
      try {
        expect(opened.mcpServers, open).toHaveProperty(journalServerName);
        for (const included of ['guest-review', 'guest-chosen']) expect(opened.skillIndex, open).toContain(included);
        for (const absent of ['guest-parent', 'owner-']) expect(opened.skillIndex, open).not.toContain(absent);
        if (!opened.sessionMcpContext) throw new Error('Expected the opened Run relay');
        await expect(callSessionMcpTool({ source: 'happier', toolName: 'skills_read', args: { skillId },
          sessionContext: opened.sessionMcpContext })).resolves.toMatchObject({ ok: true, result: { skillMd } });
      } finally {
        openLifetime.abort();
        await opened.dispose();
      }
    }
    const claude = readAgentCatalogSnapshot({ agentId: 'claude' }).agentDefinitionsById.get('claude');
    if (!claude?.catalogEntry || !claude.identity || !claude.pluginId) throw new Error('Missing bundled Claude catalog entry');
    const backend = projectEngineRuntimeContributionFromAgent(claude, claude.id);
    const provider = createNativeSessionBoundary();
    const core = await resolveBackendRuntimeCore({
      backend, agent: claude, executionSurfaces: createEmptyBackendExecutionSurfaces(),
      runtimeOwner: resolveBackendRuntimeOwner({ backend, agent: claude, runnerAgentSessionRuntimeSource: true, manifestOnlyPluginRuntime: false }),
      runtimeRegistry: null,
      nativeAgentRuntime: { sessions: { async open(request) {
        const session = await provider.open(request);
        return {
          ...session,
          async updateConfiguration() { return { status: 'applied' as const, changed: [] }; },
          async compact() { throw new Error('Unexpected native compaction in the Skill fixture'); },
        };
      } } },
      nativeAgentRuntimeIdentity: { pluginId: claude.pluginId, pluginVersion: '1.0.0', agentId: claude.id,
        localAgentId: claude.identity.localId, occurrenceId: 'protected-occurrence', isCurrent: () => true },
    });
    if (!core) throw new Error('Expected the bundled native Run backend');
    const openAgentRequestedRun = async (id: string, requesterAccountId: string) => {
      const active = new AbortController();
      const request = requestFor(id, active.signal);
      const requesterSession = { serverId: 'home', sessionId };
      const runtime = core.runtimeCore.createExecutionRunBackend({
        cwd: fixture.directory, runId: id, controllerOccurrenceId: 'protected-occurrence', scope: 'session_owned',
        backendId: claude.id, permissionMode: 'read_only',
        start: { intent: 'delegate', runClass: 'bounded', retentionPolicy: 'ephemeral', ioMode: 'request_response', capabilitySelection },
        actionRequestAttributionV1: {
          requestRef: 'parent-agent-turn', persona: requesterSession,
          requester: { serverId: 'home', accountId: requesterAccountId },
          origin: { kind: 'session', session: requesterSession, messageId: 'parent-agent-message' },
        },
        sessionInteractionHost: host,
        sessionOwnedRunScope: {
          actionInvocation: { caller: { kind: 'host' }, surface: 'agent', authority: 'account_automation' },
          requesterAccountId, runId: id, workDepth: 1, sidechainId: 'protected-sidechain',
          readCurrentRunOccurrence: request.readCurrentRunOccurrence,
          publishSupportedSessionReadActions() {}, retainInheritedProject() {},
          projectRunTranscriptSession: () => ({
            sessionId, requiresDurableTurnCompletionMarker: true,
            updateMetadata: session.updateMetadata.bind(session),
            enqueueAgentMessageCommitted: session.enqueueAgentMessageCommitted.bind(session),
          }),
        },
      });
      if (!runtime) throw new Error('Expected the native Run from Session admission');
      try {
        await runtime.provisionRuntime({ initialPrompt: 'Use the admitted guide' });
        return { async dispose() { active.abort(); await runtime.dispose(); } };
      } catch (error) {
        active.abort();
        await runtime.dispose();
        throw error;
      }
    };
    const foreign = await openAgentRequestedRun('foreign-skill-run', 'another-person');
    try {
      expect(provider.opens.at(-1)?.skills).toBeUndefined();
    } finally {
      await foreign.dispose();
    }
    const native = await openAgentRequestedRun('native-skill-run', requester.bootstrap.attribution.accountId);
    try {
      const item = provider.opens.at(-1)?.skills?.items.find(candidate => candidate.skillId === skillId);
      if (!item) throw new Error('Requester Skill was not delivered to native Run');
      const usedByRequester = { actor: guestAuthorization, input: {
        expectedRevision: 1, content: { t: 'plain', v: { key: 'skill-usage', value: { v: 1,
          lastUsedAt: { [skillId]: expect.any(Number) },
        } } },
      } };
      // The three successful Skill reads above count as the requester's use; opening this Run adds none.
      expect(skillUsageWrites).toEqual([usedByRequester, usedByRequester, usedByRequester]);
      skillUsageWrites.length = 0;
      provider.emit({ kind: 'skill-usage', skills: [{ name: item.name, path: `${item.directory}/SKILL.md` }] });
      await vi.waitFor(() => expect(skillUsageWrites).toEqual([usedByRequester]));
    } finally {
      await native.dispose();
    }
    expect(new Set([...projectReaders, ...promptReaders, ...skillReaders])).toEqual(new Set([guestAuthorization]));
    // The Home stops returning the Session to this requester; the next Run admission sees it.
    sessionAvailable = false;
    const unavailableLifetime = new AbortController();
    const unavailable = await host.composeRunToolBinding(requestFor('protected-withdrawn-run', unavailableLifetime.signal))
      .catch((error: unknown) => error);
    expect(unavailable).toMatchObject({ code: 'requester_admitted_facts_unavailable' });
    expect(privateSettingsRead).not.toHaveBeenCalled();
  } finally {
    await registration.disposeExecutionRuns();
    await registration.dispose();
    await transport.cleanup();
    await fixture.cleanup();
  }
});
