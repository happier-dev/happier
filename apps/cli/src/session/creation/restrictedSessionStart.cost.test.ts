import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { AUTHORING_MEMORY_ROUTE_V1 } from '@happier-dev/protocol/account/authoringMemory';
import { PROFILE_ROWS_ROUTE_V1, ProfileRecordV1Schema, ProfileRowsListResponseV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1, ProfileTransferRowReadResponseV1Schema } from '@happier-dev/protocol/profiles/profileTransferV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { SavedSecretResourceMaterialsResponseV1Schema, sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibrarySchemasV1';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { prepareRestrictedSessionStart } from './restrictedSessionStart';

afterEach(() => vi.restoreAllMocks());

it.each([[2, 1], [400, 3]])('pins %i Profile secret revisions in %i selected requester Home reads', async (count, readsPerStart) => {
  const serverHttpBaseUrl = 'https://requester-profile-cost.test';
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`, encryption: null };
  const profileId = 'restricted-profile';
  const selections = Array.from({ length: count }, (_, index) => {
    const resourceId = `7ca9503c-838a-4a46-9228-${String(index).padStart(12, '0')}`;
    return { name: `PROFILE_TOKEN_${index}`, resourceId, revision: index + 3,
      ref: formatSharedSavedSecretRefV1(resourceId) };
  });
  const profile = ProfileRecordV1Schema.parse({ v: 1, id: profileId, enabled: true, promptStack: [],
    secretBindings: Object.fromEntries(selections.map(({ name, ref }) => [name, ref])),
    definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: profileId,
      name: 'Restricted fixture', createdAt: 1, updatedAt: 2,
      envVarRequirements: selections.map(({ name }) => ({ name, required: true })) } },
  });
  const content = { t: 'plain', v: profile };
  const ownResourceId = '7ca9503c-838a-4a46-9228-ffffffffffff';
  // One Agent uses a secret of this person's own, the other one a secret somebody shared with them.
  const agentCatalog = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [['review', formatSharedSavedSecretRefV1(ownResourceId)], ['shared', selections[0]!.ref]]
    .map(([id, secretId]) => ({ id, name: id, title: 'Review',
    launch: { kind: 'command', command: 'review-agent', args: [] }, createdAt: 1, updatedAt: 2, env: { AGENT_HEADER: { t: 'template',
      template: 'Bearer {token}', vars: { token: { t: 'savedSecret', secretId } } } }, capabilities: {
      supportsLoadSession: true, supportsModes: 'unknown', supportsModels: 'unknown', supportsConfigOptions: 'unknown', promptImageSupport: 'no' } })) });
  const transferControl = ProfileTransferRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
    content: { t: 'plain', v: { v: 1, phase: 'active', sourceSettingsVersion: 7, migratedLogicalRevision: 7,
      inventory: [{ kind: 'account_row', id: profileId, revision: 4 }] } },
  });
  const rows = ProfileRowsListResponseV1Schema.parse({ status: 'listed', rows: [{ id: profileId, revision: 4, content }],
    nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 5, transferControl });
  const materials = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: selections.map(({ resourceId, ref, revision }) => ({
    resourceId, encryptionMode: 'plain', recipientEnvelope: null,
    entry: { ref, source: 'shared_resource', relationship: 'recipient', ownerAccountId: 'other-owner', accessSources: [{ kind: 'team', teamId: 'team', name: 'Team' }], name: resourceId,
      kind: 'token', revision, materialStatus: 'ready',
      capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
    storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
      content: { v: 1, name: resourceId, kind: 'token', value: `synthetic-value:${resourceId}` } }),
  })) });
  // This person's own Project on the Machine. One variable is a secret of theirs, the other one somebody shared with them.
  const ownMaterials = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{ resourceId: ownResourceId, encryptionMode: 'plain', recipientEnvelope: null,
    entry: { ref: formatSharedSavedSecretRefV1(ownResourceId), source: 'shared_resource', relationship: 'owner', ownerAccountId: 'requester', name: 'shop', kind: 'token',
      revision: 1, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
    storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: ownResourceId, mode: 'plain', content: { v: 1, name: 'shop', kind: 'token', value: 'shop-value' } }) }] });
  const projectKey = { kind: 'project-organization', serverId: 'requester-home', projectKey: 'shop' };
  let projectBindings: Record<string, { ref: string; revision: number }> = {};
  // A prompt this person's coding Sessions always start with.
  const promptRow = { id: 'style', ownerAccountId: 'requester', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_doc.v2', title: 'Style' }),
    body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, markdown: 'Answer briefly.', createdAtMs: 1, updatedAtMs: 1 }) }) };
  // Another folder there is a Project of a Team. The Team owns its handbook and design system; the person who made them has no Account any more.
  const teamRow = (id: string, kind: string, body: object) => ({ ...promptRow, id, ownerAccountId: undefined, owner: { kind: 'team', teamId: 'team' },
    access: 'view', canManageGrants: false, canDelete: false,
    header: encodePlainArtifactStoredContent({ v: 1, kind, title: id }), body: encodePlainArtifactStoredContent({ body: JSON.stringify(body) }) });
  const teamRows = [teamRow('handbook', 'prompt_doc.v2', { v: 1, markdown: 'Team: ship behind a flag.', createdAtMs: 1, updatedAtMs: 1 }),
    teamRow('design', 'design_system.v1', { v: 1, kind: 'design_system.v1', designMarkdown: 'Buttons are square.', provenance: [], specimens: [], assets: [],
      tokenModes: [{ id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-surface': '#fff' } }] })];
  let teamDocuments = teamRows;
  let teamSourceStatus = 200;
  const teamSource = { id: 'team-shop', revision: 1, name: 'Shop', owner: { kind: 'team', teamId: 'team' }, createdByAccountId: null, audience: [], attachments: [
    { purpose: 'context', entry: { id: 'handbook', ref: { kind: 'doc', artifactId: 'handbook' }, enabled: true, required: true, placement: 'system_append' } },
    { purpose: 'design_system', ref: { kind: 'design_system', artifactId: 'design' }, revision: { kind: 'pinned', bodyVersion: 1 } }] };
  vi.spyOn(axios, 'request').mockImplementation(async config => {
    expect(new URL(String(config.url)).pathname).toBe('/v1/projects/sources/team-shop');
    expect(config.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    return { status: teamSourceStatus, data: teamSourceStatus === 200 ? { ok: true, source: teamSource, canManage: false }
      : { ok: false, errorCode: 'not_found', error: 'not_found' } };
  });
  const promptRows = PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1, content: { t: 'plain', v: key === 'coding'
    ? { key, value: { v: 1, scope: { kind: key }, entries: [{ id: 'always', ref: { kind: 'doc', artifactId: promptRow.id }, enabled: true, placement: 'system_append' }] } }
    : emptyPromptLibraryRecordV1(key) } }));
  const memberReads: unknown[] = [];
  vi.spyOn(axios, 'post').mockImplementation(async (input, body) => {
    const url = new URL(String(input));
    if (url.origin === serverHttpBaseUrl && url.pathname === '/v1/teams/members/list') {
      memberReads.push(body);
      return { status: 200, data: { nextCursor: null, items: [{ v: 1, id: 'membership', teamId: 'team', accountId: 'teammate',
        account: { name: null, firstName: null, lastName: null, username: 'teammate', avatarUrl: null }, role: 'member', status: 'active', historyAccess: 'all_existing',
        management: { kind: 'native' }, joinedAt: 1, capabilities: { setRole: false, assignableRoles: [], suspend: false, reactivate: false, remove: false, setManagement: false } }] } };
    }
    if (url.origin === serverHttpBaseUrl && url.pathname === '/v1/artifacts/read') return artifactReadResponse(body, id => [promptRow, ...teamDocuments].find(row => row.id === id) ?? null);
    if (url.origin === serverHttpBaseUrl && url.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return { status: 200, data: { status: 'listed', coverage: 'complete',
      rows: [[{ kind: 'workspace-ref', serverId: 'requester-home', id: 'shop-folder' }, { id: 'shop-folder', serverId: 'requester-home', machineId: 'other-machine',
        rootPath: '/work/shop', projectKey: 'shop', createdAtMs: 1 }],
      [{ kind: 'workspace-ref', serverId: 'requester-home', id: 'team-folder' }, { id: 'team-folder', serverId: 'requester-home', machineId: 'other-machine',
        rootPath: '/work/team', projectKey: 'team', createdAtMs: 1, source: { sourceId: 'team-shop', revision: 1 } }], [projectKey, { environmentBindings: { v: 1, bindings: projectBindings } }]]
        .map(([key, value]) => ({ key, revision: 1, content: { t: 'plain', v: { key, value } } })) } };
    throw new Error(`Unexpected requester Home request: ${url.pathname}`);
  });
  const toolServers = { v: 1, servers: ['there', 'elsewhere'].map(id => ({ id, name: `name-${id}`, transport: 'stdio', stdio: { command: 'private-command', args: [] },
    env: {}, createdAt: 1, updatedAt: 1 })), bindings: [['there', 'other-machine'], ['elsewhere', 'own-machine']].map(([serverId, machineId]) => ({
      id: `rule-${serverId}`, serverId, enabled: true, target: { t: 'machine', machineId }, createdAt: 1, updatedAt: 1 })) };
  const scmGitIdentity = { name: 'Guest Person', email: 'guest@example.test' };
  const materialRequests: string[][] = [];
  let removedResourceId: string | null = null;
  let failResourceId: string | null = null;
  let linkedResourceId: string | null = null;
  vi.spyOn(axios, 'get').mockImplementation(async (input, config) => {
    const url = new URL(String(input));
    expect(url.origin).toBe(serverHttpBaseUrl);
    expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    if (url.pathname === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: { scmGitIdentity } } } };
    if (url.pathname === ACP_CATALOG_ROWS_ROUTE_V1) return { status: 200, data: { status: 'present', revision: 4, content: { t: 'plain', v: agentCatalog } } };
    if (url.pathname === '/v4/connect/qualified/group') return { status: 200, data: { group: { v: 1,
      ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'pool-1' }, incarnation: 'pool-incarnation',
      displayName: 'Pool', policy: { v: 2 }, activeConnectedAccountId: 'account-now', generation: 1, runtimeStateRevision: 1,
      state: { v: 1 }, createdAt: 1, updatedAt: 1, members: [] } } };
    if (url.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (url.pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (url.pathname === `${AUTHORING_MEMORY_ROUTE_V1}/lastUsedProfile`) return { status: 200, data: { status: 'absent' } };
    if (url.pathname === `${PROFILE_ROWS_ROUTE_V1}/reference-guard`) return { status: 200, data: { status: 'ready', revision: 5 } };
    const document = teamDocuments.find(row => url.pathname === `/v1/artifacts/${row.id}`);
    if (document) return { status: 200, data: document };
    if (url.pathname === '/v1/artifacts') return { status: 200, data: artifactListResponse(url.toString(), []) };
    if (url.pathname === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: toolServers } } };
    if (url.pathname === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: promptRows } };
    if (url.pathname === PROFILE_TRANSFER_ROUTE_V1) return { status: 200, data: transferControl };
    if (url.pathname === PROFILE_ROWS_ROUTE_V1) return { status: 200, data: rows };
    if (url.pathname === '/v1/account/saved-secrets/resources/materials') {
      const target = new URL(axios.getUri({ ...config, url: String(input) }));
      const selected = target.searchParams.getAll('resourceIds');
      expect(selected.length).toBeGreaterThan(0);
      materialRequests.push(selected);
      if (`GET ${target.pathname}${target.search} HTTP/1.1`.length > 8190) return { status: 431 };
      if (failResourceId && selected.includes(failResourceId)) return { status: 503 };
      return { status: 200, data: { resources: [...materials.resources, ...ownMaterials.resources].filter(row => 'resourceId' in row
        && selected.includes(row.resourceId) && row.resourceId !== removedResourceId).map(row => 'resourceId' in row && row.resourceId === linkedResourceId
        ? { ...row, storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: row.resourceId, mode: 'plain', content: { v: 2, name: row.resourceId, kind: 'token',
          source: { kind: 'external', contribution: { pluginId: 'example.vault', localId: 'vault' }, account: 'account', reference: 'vault://item/db' } } }) } : row) } };
    }
    throw new Error(`Unexpected requester Home read: ${url.pathname}`);
  });
  const prepare = () => prepareRestrictedSessionStart({ credentials, serverHttpBaseUrl, serverIdentityId: 'requester-home',
    spawnInput: { profileId }, isCurrent: async () => true });
  const prepared = await prepare();
  expect(prepared).toMatchObject({ ok: true, secretReferenceOverlay: { v: 1,
    bindings: Object.fromEntries(selections.map(({ name, ref, revision }) => [name, { ref, revision }])) } });
  expect(JSON.stringify(prepared)).not.toContain('synthetic-value:');
  expect(materialRequests).toHaveLength(readsPerStart);
  expect(materialRequests.flat()).toEqual(selections.map(({ resourceId }) => resourceId));
  const last = selections.at(-1)!;
  materialRequests.length = 0;
  // Read here, on this person's device: a secret their Agent uses inside a longer value, and the account a Pool uses now.
  const connectedServices = { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'group' as const, groupId: 'pool-1' } } };
  const startAgent = (definitionId: string, custodianAccountId = 'computer-owner') => prepareRestrictedSessionStart({ custodianAccountId, credentials, serverHttpBaseUrl, serverIdentityId: 'requester-home', isCurrent: async () => true, spawnInput: {
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId }, connectedServices,
  } });
  await expect(startAgent('review')).resolves.toEqual(expect.objectContaining({ ok: true, startValues: { agent: { ...agentCatalog.definitions[0], env: {} },
    agentSecretEnvironmentNames: ['AGENT_HEADER'],
    // This Home fixture has no Skill rules to read, and the start says so.
    secretEnvironmentNames: ['AGENT_HEADER'], prompts: { inheritedBlocks: ['Answer briefly.'], sessionBlocks: [] }, skillsIncomplete: true, gitIdentity: scmGitIdentity },
    secretEnvironment: { AGENT_HEADER: 'Bearer shop-value' },
    connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'account-now' } } } }));
  expect(materialRequests).toEqual([[ownResourceId]]);
  await expect(startAgent('shared')).resolves.toMatchObject({ ok: false, effectAttempted: false, details: { name: 'AGENT_HEADER', reason: 'not_shareable' } });
  // On their own Restricted Machine it reaches nobody else.
  await expect(startAgent('shared', 'requester')).resolves.toMatchObject({ ok: true, secretEnvironment: { AGENT_HEADER: `Bearer synthetic-value:${selections[0]!.resourceId}` } });
  // The computer's owner shared it with this person, so they have it there already.
  await expect(startAgent('shared', 'other-owner')).resolves.toMatchObject({ ok: true, secretEnvironment: { AGENT_HEADER: `Bearer synthetic-value:${selections[0]!.resourceId}` } });
  materialRequests.length = 0;
  const startIn = (path: string, custodianAccountId?: string) => prepareRestrictedSessionStart({ custodianAccountId: custodianAccountId ?? 'computer-owner', credentials, serverHttpBaseUrl, serverIdentityId: 'requester-home', machineId: 'other-machine',
    isCurrent: async () => true, spawnInput: { directory: { kind: 'path', path } } });
  const startInShop = (custodianAccountId?: string) => startIn('/work/shop', custodianAccountId);
  projectBindings = { SHOP_TOKEN: { ref: formatSharedSavedSecretRefV1(ownResourceId), revision: 1 } };
  await expect(startInShop()).resolves.toMatchObject({ ok: true, startValues: { project: true }, startProject: { rows: { setups: [{ key: projectKey }] }, secrets: { SHOP_TOKEN: 'shop-value' } } });
  // What the Team gives every Session of its Project comes along too, read with this person's own access and after their own prompts.
  await expect(startIn('/work/team')).resolves.toMatchObject({ ok: true, startValues: { prompts: {
    inheritedBlocks: ['Answer briefly.', 'Team: ship behind a flag.'], sessionBlocks: [expect.stringContaining('Buttons are square.')] } } });
  teamDocuments = teamRows.filter(({ id }) => id !== 'handbook');
  await expect(startIn('/work/team')).resolves.toMatchObject({ ok: false, effectAttempted: false });
  teamDocuments = teamRows;
  teamSourceStatus = 404;
  await expect(startIn('/work/team')).resolves.toMatchObject({ ok: true, startValues: { prompts: { inheritedBlocks: ['Answer briefly.'], sessionBlocks: [], incomplete: true } } });
  projectBindings = { ...projectBindings, SHARED_TOKEN: { ref: selections[0]!.ref, revision: selections[0]!.revision } };
  await expect(startInShop()).resolves.toMatchObject({ ok: false, effectAttempted: false, details: { name: 'SHARED_TOKEN' } });
  await expect(startInShop('requester')).resolves.toMatchObject({ ok: true, startProject: { secrets: { SHOP_TOKEN: 'shop-value', SHARED_TOKEN: `synthetic-value:${selections[0]!.resourceId}` } } });
  await expect(startInShop('other-owner')).resolves.toMatchObject({ ok: true, startProject: { secrets: { SHARED_TOKEN: `synthetic-value:${selections[0]!.resourceId}` } } });
  // Another computer's owner is a member of the Team the secret came through; a start asks that once.
  await expect(startInShop('teammate')).resolves.toMatchObject({ ok: true, startProject: { secrets: { SHARED_TOKEN: `synthetic-value:${selections[0]!.resourceId}` } } });
  expect(memberReads).toEqual(['computer-owner', 'computer-owner', 'teammate'].map(query => ({ v: 1, teamId: 'team', filter: 'all', query })));
  // The names of the tool servers it would use go to a Machine that can't read this person's list, and to no other.
  const startCodex = (withheld: boolean) => prepareRestrictedSessionStart({ credentials, serverHttpBaseUrl, serverIdentityId: 'requester-home', machineId: 'other-machine',
    isCurrent: async () => true, ...(withheld ? { toolServersServerId: 'requester-home', bringsSignIn: true } : {}),
    spawnInput: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, connectedServices } });
  await expect(startCodex(true)).resolves.toMatchObject({ ok: true, startValues: { mcp: { servers: [{ id: 'there', name: 'name-there' }] } } });
  const readableThere = await startCodex(false);
  expect(readableThere.ok && readableThere.startValues).not.toHaveProperty('mcp');
  materialRequests.length = 0;
  removedResourceId = last.resourceId;
  await expect(prepare()).resolves.toMatchObject({ ok: false, errorCode: 'saved_secret_unavailable',
    effectAttempted: false, details: { name: last.name, reason: 'unavailable' } });
  // A value that stays in a vault can't go to that Machine, and the start says so.
  removedResourceId = null;
  linkedResourceId = last.resourceId;
  await expect(prepare()).resolves.toMatchObject({ ok: false, errorCode: 'saved_secret_unavailable',
    effectAttempted: false, details: { name: last.name, reason: 'linked_to_vault' } });
  linkedResourceId = null;
  materialRequests.splice(readsPerStart);
  const selected = selections.map(({ resourceId }) => resourceId);
  expect(materialRequests).toHaveLength(readsPerStart);
  expect(materialRequests.flat()).toEqual(selected);

  if (count > 2) {
    removedResourceId = null;
    failResourceId = last.resourceId;
    await expect(prepare()).rejects.toThrow('saved_secret_catalog_http_503');
    expect(materialRequests.slice(readsPerStart).flat()).toEqual(selected);
  }
});
