import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { isHomeReconnectInterruption } from '@/api/client/retryHomeOperation';
import { createSessionPromptPlanResolver } from '@/agent/prompting/coding/sessionPromptPlan';
import { bindRequesterSessionCredentialScope } from '@/persistence';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { accountSettingsParse, buildBackendTargetKeyV2, renderSessionRoleBlockV1 } from '@happier-dev/protocol';
import { createAdmittedRoleOverridesSource } from '@/session/roles/admittedRoleOverrides';
import { createSessionRoleContext } from '@/session/roles/sessionRoleContext';
import { createRoleSourceReader } from '@/session/roles/roleSources';
import type { DaemonAgentRuntimeTurnContributionsBridge } from '@/agent/runtime/session/process/agentRuntimeDaemonTurnContributionsBridge';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// Only Home HTTP and the control listener are substituted. Signed requester custody,
// the daemon dispatcher, Account prompt inventory and Prompt Stack rendering stay real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43131, stop: async () => {} };
} }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); boundary.control = null; });

function promptDoc(id: string, markdown: string) {
  return { id, ownerAccountId: 'requester', access: 'owner', encryptionMode: 'plain',
    header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_doc.v2', title: id }),
    body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, markdown, createdAtMs: 1, updatedAtMs: 1 }) }),
    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
}
const entry = (artifactId: string, required = true) => ({ id: artifactId, ref: { kind: 'doc' as const, artifactId }, enabled: true,
  required, placement: 'system_append' as const });

function connectAdmittedFacts(
  h: Awaited<ReturnType<typeof createInstalledProjectAgentDaemonFixture>>,
): NonNullable<DaemonAgentRuntimeTurnContributionsBridge['readAdmittedFacts']> {
  return async (demand, signal) => {
    signal?.throwIfAborted();
    const result = await h.dispatch({ kind: 'admitted_facts.read', demand });
    if (!result.ok) throw new PluginError(result.error);
    if (result.result.kind !== 'admitted_facts') throw new Error('Expected admitted daemon facts');
    return result.result.facts;
  };
}

it('renders a placed Session runner’s Account and Session attachments with its requester’s custody and refuses another person’s Session', async () => {
  const homeServerIdentityId = 'srv_prompt_sources';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    homeServerIdentityId,
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: homeServerIdentityId }),
  });
  // The runner holds only Session credentials; its daemon renders with the requester's own.
  expect(h.requester.bootstrap.attribution.accountId).toBe('requester');
  expect(h.requester.bootstrap.credentials.token).not.toBe('custodian-token');
  const docs = new Map([
    ['account-doc', promptDoc('account-doc', 'ACCOUNT_RULE')],
    ['project-doc', promptDoc('project-doc', 'PROJECT_RULE')],
    ['session-doc', promptDoc('session-doc', 'SESSION_NOTE')],
    ['shared-doc', promptDoc('shared-doc', 'COMMON_NOTE')],
  ]);
  const attribution = h.requester.bootstrap.attribution;
  const projectKey = 'project';
  const organizationKey = { kind: 'project-organization', serverId: homeServerIdentityId, projectKey } as const;
  const workspaceRow = createPlainProjectAccountRefRow({
    id: 'workspace', serverId: homeServerIdentityId, machineId: 'machine', rootPath: h.cwd, projectKey, createdAtMs: 1,
  }, 1);
  const projectRow = { key: organizationKey, revision: 1,
    content: { t: 'plain', v: { key: organizationKey, value: { promptStack: [entry('project-doc')] } } } };
  const metadata = createTestMetadata({ machineId: 'machine', path: h.cwd, workspaceId: 'workspace' });
  const readHome = vi.mocked(axios.get).getMockImplementation()!;
  const writeHome = vi.mocked(axios.post).getMockImplementation()!;
  let foreignOwner = false;
  let missingOptional = false;
  let cutAt: string | undefined;
  const cut = (path: string) => {
    if (path !== cutAt) return;
    cutAt = undefined;
    throw new axios.AxiosError('read ECONNRESET', 'ECONNRESET');
  };
  let sessionReads = 0;
  const sharedDocReads = { headers: 0, body: 0 };
  const libraryReaders: unknown[] = [];
  vi.mocked(axios.get).mockImplementation(async (url, config) => {
    const path = new URL(String(url)).pathname;
    cut(path);
    if (path === `/v2/sessions/${h.sessionId}`) {
      sessionReads++;
      return { status: 200, data: { session: createSessionRecordFixture({
        id: h.sessionId, encryptionMode: 'plain', dataEncryptionKey: null,
        projectKey, metadata: JSON.stringify({ ...metadata, work: { promptStack: [entry('session-doc'),
          { ...entry('shared-doc'), id: 'session-shared' }, ...(missingOptional ? [entry('optional-missing', false)] : [])] } }),
        share: foreignOwner ? { accessLevel: 'view', canApprovePermissions: false } : null,
      }) } };
    }
    if (path === '/v1/account/entity-rows/prompt-library') {
      libraryReaders.push(config?.headers?.Authorization);
      return { status: 200, data: { status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => {
        const record = emptyPromptLibraryRecordV1(key);
        return { key, revision: 1, content: { t: 'plain', v: record.key === 'coding'
          ? { ...record, value: { ...record.value, entries: [entry('account-doc'), entry('shared-doc')] } } : record } };
      }) } };
    }
    return await readHome(url, config);
  });
  vi.mocked(axios.post).mockImplementation(async (url, body, config) => {
    const path = new URL(String(url)).pathname;
    cut(path);
    if (path === '/v1/artifacts/read') return artifactReadResponse(body, artifactId => {
      if (artifactId === 'shared-doc') sharedDocReads[body?.projection === 'headers' ? 'headers' : 'body']++;
      return docs.get(artifactId) ?? null;
    });
    if (path === '/v1/account/project-rows/read' || path === '/v1/account/project-rows/list') {
      expect(config?.headers?.Authorization).toBe(`Bearer ${h.requester.bootstrap.credentials.token}`);
      return projectAccountRowsReadHttpResponse([workspaceRow, projectRow], String(url), body);
    }
    return await writeHome(url, body, config);
  });
  const read = () => h.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'prompt_library_sources' } });

  const facts = await read();
  if (!facts.ok || facts.result.kind !== 'admitted_facts' || facts.result.facts.kind !== 'prompt_library_sources'
    || facts.result.facts.sources.status !== 'ready') throw new Error('Expected ready Prompt Library sources');
  const sources = facts.result.facts.sources;
  expect(sources).toMatchObject({ status: 'ready', incomplete: false });
  expect(sources.inheritedBlocks.join('\n')).toContain('ACCOUNT_RULE');
  expect(sources.inheritedBlocks.join('\n')).not.toContain('SESSION_NOTE');
  expect(sources.sessionBlocks.join('\n')).toContain('SESSION_NOTE');
  expect(libraryReaders.length).toBeGreaterThan(0);
  expect(new Set(libraryReaders)).toEqual(new Set([`Bearer ${h.requester.bootstrap.credentials.token}`]));

  const enqueue = vi.fn(async () => ({ persisted: true as const, delivered: false as const }));
  const unexpected = async () => { throw new Error('Unexpected plugin operation'); };
  const readFacts = connectAdmittedFacts(h);
  const preparePrompt = () => createSessionPromptPlanResolver({
    opts: {
      credentials: bindRequesterSessionCredentialScope({ token: 'placed-runner-token', encryption: null }, {
        serverId: attribution.serverId, serverHttpBaseUrl: h.requester.bootstrap.serverHttpBaseUrl,
        requesterSession: { sessionId: h.sessionId, attribution },
      }),
      accountSettingsContext: {
        source: 'network', sessionHostLaunchOnly: true, settings: accountSettingsParse({}),
        settingsVersion: 0, loadedAtMs: 0, settingsSecretsReadKeys: [], whenRefreshed: null,
      },
    },
    session: { sessionId: h.sessionId, getMetadataSnapshot: () => metadata,
      getProjectKey: () => projectKey, enqueueSessionEventCommitted: enqueue },
    agentId: h.retainedAgent.agentId, machineId: 'machine', directory: h.cwd,
    serverId: attribution.serverId, memoryRecallGuidanceEnabled: false, readNativeSessionId: () => 'native',
    daemonBridge: {
      resolvePrompt: async () => ({ kind: 'prompt', promptAssetBlocks: [], toolPromptContributions: [] }),
      resolveAgentComposition: unexpected, resolveComposerReference: unexpected, resolveComposerAttachment: unexpected,
      afterComposerAttachmentMessageAccepted: unexpected, transformAgentContext: unexpected,
      transformSessionInput: unexpected, transformAgentRequest: unexpected,
      async readAdmittedFacts(demand, signal) {
        expect(signal).toBeInstanceOf(AbortSignal);
        return await readFacts(demand, signal);
      },
    },
  })();
  sessionReads = 0;
  sharedDocReads.headers = 0;
  sharedDocReads.body = 0;
  const prompt = await preparePrompt();
  const order = ['ACCOUNT_RULE', 'PROJECT_RULE', 'SESSION_NOTE'].map(text => prompt.indexOf(text));
  expect(order[0], 'admitted Account context').toBeGreaterThanOrEqual(0);
  expect(order[1], 'admitted Project context').toBeGreaterThanOrEqual(0);
  expect(order[2], 'admitted Session context').toBeGreaterThanOrEqual(0);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  expect.soft(sessionReads, 'Home Session GETs per protected prompt prepare').toBe(1);
  expect.soft(sharedDocReads, 'Home projections per shared Prompt Doc').toEqual({ headers: 1, body: 1 });
  expect(enqueue).not.toHaveBeenCalled();

  // Each of these reads can be the one that is cut off. The start reads again instead of ending.
  for (const path of [`/v2/sessions/${h.sessionId}`, '/v1/artifacts/read', '/v1/account/project-rows/read']) {
    cutAt = path;
    await expect(preparePrompt(), path).rejects.toSatisfy(isHomeReconnectInterruption);
    expect(cutAt, path).toBeUndefined();
    expect(await preparePrompt(), path).toBe(prompt);
  }

  missingOptional = true;
  expect(await preparePrompt()).toContain('ACCOUNT_RULE');
  expect(enqueue).toHaveBeenLastCalledWith(expect.objectContaining({ capabilityNoticeV1: {
    v: 1, items: [expect.objectContaining({ code: 'prompt_library_unavailable' })],
  } }), undefined, { awaitDelivery: false });

  // A Session its requester no longer owns gets the typed refusal and no library read.
  foreignOwner = true;
  const reads = libraryReaders.length;
  expect(await read()).toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
  expect(libraryReaders).toHaveLength(reads);
});

it.each([false, true])('returns the Full guest’s terminal prompt choices when plan guidance is %s', async planStepsGuidance => {
  const homeServerIdentityId = 'srv_guest_terminal_prompts';
  const requesterCredentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.fixture`,
    encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(91) } };
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    homeServerIdentityId, freshRequesterCustody: true, requesterCredentials,
    externalActionAccountId: 'custodian',
    machineAccess: { custodianAccountId: 'custodian', role: 'use', admitted: true },
    accountSettings: { codingPromptBehaviorV1: { v: 1, planStepsGuidance: !planStepsGuidance } },
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: homeServerIdentityId }),
    async readAdditionalHttpResponse(url, config) {
      if (config?.headers?.Authorization !== `Bearer ${requesterCredentials.token}`) return undefined;
      if (url.endsWith('/v1/account/encryption/currentness')) {
        const { createAccountEncryptionCurrentnessRequestFixture } = await import('@/testkit/backends/sessionFixtures');
        return createAccountEncryptionCurrentnessRequestFixture(requesterCredentials)();
      }
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: null, version: 0 } };
      return undefined;
    },
  });
  const { attribution } = h.requester.bootstrap;
  expect(h.requester.bootstrap).toMatchObject({ accountEncryptionMode: 'e2ee', settingsWithheld: true });
  const codingPromptBehaviorV1 = accountSettingsParse({ codingPromptBehaviorV1: {
    v: 1, planStepsGuidance, responseOptions: planStepsGuidance ? 'agent' : 'disabled',
  } }).codingPromptBehaviorV1;
  h.tracked.scopedSessionRequester = { attribution, homeServerIdentityId, startValues: {
    codingPromptBehaviorV1, prompts: { inheritedBlocks: ['Guest prompt'], sessionBlocks: [] },
  } };

  await expect(connectAdmittedFacts(h)({ kind: 'session_prompt_sources', includeProject: true })).resolves.toMatchObject({
    kind: 'session_prompt_sources', codingPromptBehaviorV1,
    sources: { status: 'ready', inheritedBlocks: ['Guest prompt'] },
  });
});

it('renders a protected Session Role using the overrides produced for its requester', async () => {
  const homeServerIdentityId = 'srv_role_overrides';
  const readers: unknown[] = [];
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    homeServerIdentityId,
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: homeServerIdentityId }),
    async readAdditionalHttpResponse(url, config) {
      if (new URL(url).pathname !== '/v1/account/entity-rows/prompt-library') return undefined;
      readers.push(config?.headers?.Authorization);
      return { status: 200, data: { status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
        key,
        revision: 1,
        content: { t: 'plain', v: key === 'role-overrides' ? { key, value: { v: 1, overrides: {
          builder: { roleId: 'builder', workspaceWrites: 'deny', instructionsOverride: 'REQUESTER_OVERRIDE' },
        } } } : emptyPromptLibraryRecordV1(key) },
      })) } };
    },
  });
  const { attribution, credentials } = h.requester.bootstrap;
  expect(attribution.accountId).toBe('requester');
  expect(credentials.token).not.toBe('custodian-token');

  const readFacts = vi.fn(connectAdmittedFacts(h));
  const source = createAdmittedRoleOverridesSource(readFacts, attribution.accountId);
  const role = createSessionRoleContext({
    readMetadata: () => ({ work: { sessionRolesV1: { roleId: 'builder', overrides: {}, sessionRoles: {}, notes: '' } } }),
    readOrganization: async () => ({}),
    readRoleSources: createRoleSourceReader({}),
    readDefaultEngine: () => ({ agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' }) }),
    readAccountRoleOverrides: source.read,
    prepareAccountRoleOverrides: source.prepare,
  });

  const context = await role.resolvePromptContext();
  expect(context).toBeDefined();
  expect(renderSessionRoleBlockV1(context!)).toContain('REQUESTER_OVERRIDE');
  expect(role.readWorkspaceWrites()).toBe('deny');
  expect(readFacts.mock.calls.map(([demand]) => demand)).toEqual([{ kind: 'role_overrides' }]);
  expect(new Set(readers)).toEqual(new Set([`Bearer ${credentials.token}`]));
});
