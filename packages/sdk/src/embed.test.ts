import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { afterEach, describe, expect, it, vi } from 'vitest';

// HTTP is the system boundary; SDK grant composition, identity binding and
// result admission stay real beneath this adapter.
vi.mock('undici/index.js', async importOriginal => {
  const { default: undici } = await importOriginal<typeof import('undici/index.js')>();
  const request = async (url: URL, options: RequestInit) => {
    // These transport fixtures model a predecessor Home. Current and rotated
    // Home responses run through the loopback HTTP suite in privacy.test.ts.
    const response = new URL(String(url)).pathname === '/v1/account/encryption/currentness'
      ? new Response(null, { status: 404 }) : await fetch(url, options);
    const bytes = new Uint8Array(await response.arrayBuffer());
    return { statusCode: response.status, headers: {}, body: {
      destroy() {}, async *[Symbol.asyncIterator]() { yield bytes; },
    } };
  };
  return { default: { ...undici, request } };
});

import { connect } from './index.js';
import { formatAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import {
  createActionExecutor,
  deriveBoxPublicKeyFromSeed, openBoxBundle, openEncryptedDataKeyEnvelopeV1,
  ExternalActionRequestEnvelopeV2Schema, openExternalActionRequestV2,
  prepareExternalActionResponseV2,
  sealEncryptedDataKeyEnvelopeV1, wrapApiTokenEncryptionAccessV1, V2SessionByIdResponseSchema,
} from '@happier-dev/protocol';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveBoxSecretKeyFromSeed } from '@happier-dev/protocol/crypto/boxBundle';
import { sealSessionOwnerMetadataEnvelopeV1, SessionOwnerMetadataV1Schema } from '@happier-dev/protocol/sessions';
import { EmbedSessionOptionsV1Schema } from '@happier-dev/protocol/embed';

const TOKEN_ID = '123e4567-e89b-42d3-a456-426614174000';
const TOKEN = `hap_v1_${TOKEN_ID}_${encodeBase64(new Uint8Array(32).fill(8), 'base64url')}`;
const config = { v: 1, ui: { attachments: true }, newChat: { enabled: true },
  organization: { folderId: 'leads', tagIds: ['inbound', 'hot'] }, style: null };
const connectedServices = { v: 2, bindingsByServiceId: {
  'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: 'work' },
} } as const;
const grant = { v: 1, actions: { families: ['session_transcripts', 'session_targeting', 'messaging'],
  ids: ['session.spawn_new', 'session.model.set'] }, targets: null, approve: true,
  origins: ['https://crm.example'], models: null, permissionModes: ['default'],
  create: { machineId: 'machine-1', agentTargetKey: 'agent:happier.agent.claude/claude', directory: 'managed',
    placement: config.organization, connectedServices } };
const self = { accountId: 'account-1', accountEncryptionMode: 'plain', credentialId: TOKEN_ID, parentTokenId: null,
  expiresAt: null, grant, embedConfig: config };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
// The real HTTP owner validates this recipient projection before returning it.
const plainSession = V2SessionByIdResponseSchema.parse({ session: { id: 'session-1', seq: 0, createdAt: 0, updatedAt: 0,
  active: false, activeAt: 0, encryptionMode: 'plain', metadata: '{}', metadataVersion: 0,
  agentState: null, agentStateVersion: 0, dataEncryptionKey: null } }).session;
function mintResponse(body: Record<string, unknown>) {
  const id = String(body.tokenId);
  return json({ token: `hap_v1_${id}_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb`,
    apiToken: { tokenId: id, label: { content: (body.label as { content: unknown }).content, recipientEnvelope: null }, displayPrefix: `hap_v1_${id.slice(0, 8)}`,
      createdAt: '2026-09-30T00:00:00.000Z', lastUsedAt: null, expiresAt: body.expiresAt,
      hasEncryptionAccess: false, hasUnattendedTeamAccess: false, grant: body.grant,
      parentTokenId: TOKEN_ID, activeChildCount: 0, embedConfig: null } });
}

afterEach(() => vi.unstubAllGlobals());

describe('SDK embed helpers', () => {
  it('reads the authenticated embed configuration and refuses an ordinary API key', async () => {
    const fetchBoundary = vi.fn(async (_url: URL | RequestInfo, _options?: RequestInit) => json(self));
    vi.stubGlobal('fetch', fetchBoundary);
    const client = connect({ endpoint: 'https://happier.example', token: TOKEN });
    try {
      await expect(client.embed.get()).resolves.toEqual(config);
      expect(String(fetchBoundary.mock.calls[0]?.[0])).toBe('https://happier.example/v1/auth/api-tokens/self');
      fetchBoundary.mockImplementation(async () => json({ ...self, embedConfig: null }));
      await expect(client.embed.get()).rejects.toMatchObject({ code: 'not_an_embed_key' });
    } finally { await client.close(); }
  });

  it('attenuates session and new-chat children and sends attribution to the mint owner', async () => {
    const requests: Array<{ path: string; body?: Record<string, unknown> }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
      const path = url.pathname;
      const body = options.body ? JSON.parse(String(options.body)) as Record<string, unknown> : undefined;
      requests.push({ path, body });
      if (path.endsWith('/self')) return json(self);
      if (path.endsWith('/children/create')) {
        return mintResponse(body ?? {});
      }
      return json({ session: plainSession });
    }));
    const client = connect({ endpoint: 'https://happier.example', token: TOKEN });
    try {
      const created = await client.embed.createCredential({ sessionId: 'session-1',
        embedPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9_AsrhtHHw',
        expiresInSeconds: 900, requireCreatedBy: TOKEN_ID });
      expect(created).toEqual({ token: expect.stringContaining('hap_v1_'), tokenId: expect.any(String),
        expiresAt: expect.any(String) });
      const sessionMint = requests.find((r) => r.path.endsWith('/children/create'))?.body;
      expect(sessionMint?.requireCreatedByChildTokenId).toBe(TOKEN_ID);
      expect(sessionMint?.grant).toEqual({ ...grant, actions: {
        families: ['session_transcripts', 'messaging'], ids: ['session.model.set'] },
        targets: { sessions: ['session-1'], machines: [] }, create: null });
      requests.length = 0;
      const newChat = await client.embed.createCredential({
        embedPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9_AsrhtHHw', expiresInSeconds: 900 });
      expect(newChat.tokenId).toEqual(expect.any(String));
      expect(requests.find((r) => r.path.endsWith('/children/create'))?.body?.grant).toEqual({
        ...grant, actions: { families: [], ids: ['session.spawn_new'] }, approve: false,
        targets: { sessions: [], machines: ['machine-1'] } });
      expect(requests.some((r) => r.path.endsWith('/revoke'))).toBe(false);
    } finally { await client.close(); }
  });

  it('refuses an empty listing filter before it could list the whole account', async () => {
    const fetchBoundary = vi.fn(async () => json({ ...self, embedConfig: {
      ...config, organization: { folderId: null, tagIds: [] } } }));
    vi.stubGlobal('fetch', fetchBoundary);
    const client = connect({ endpoint: 'https://happier.example', token: TOKEN });
    try {
      await expect(client.embed.listSessions()).rejects.toMatchObject({ code: 'listing_filter_required' });
      expect(fetchBoundary).toHaveBeenCalledTimes(1);
    } finally { await client.close(); }
  });

  it('uses independent organization defaults and passes ANY tags to the canonical listing owner', async () => {
    const queries: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
      if (url.pathname.endsWith('/self')) return json({ ...self, grant: { ...grant, create: null } });
      const body = JSON.parse(String(options.body)) as { requestId: string; input: { query: unknown } };
      queries.push(body.input.query);
      return json({ v: 1, actionId: 'session.list', requestId: body.requestId, execution: { ok: true,
        result: { queryVersion: 1, sessions: [], nextCursor: null, hasNext: false,
          attentionNextCursor: null, attentionHasNext: false } } });
    }));
    const client = connect({ endpoint: 'https://happier.example', token: TOKEN });
    try {
      await expect(client.embed.listSessions()).resolves.toMatchObject({ sessions: [] });
      expect(queries[0]).toMatchObject({ folderIds: ['leads'], tagIds: { include: ['hot', 'inbound'], exclude: [] } });
      await client.embed.listSessions({ folderId: null, tagIds: ['other'], includeInactive: false });
      expect(queries[1]).toMatchObject({ folderIds: [], tagIds: { include: ['other'], exclude: [] }, includeInactive: false });
      await expect(client.embed.listSessions({ folderId: null, tagIds: [] })).rejects.toMatchObject({ code: 'listing_filter_required' });
      expect(queries).toHaveLength(2);
    } finally { await client.close(); }
  });

  it.each([true, false])('routes E2EE listing through an admitted Machine independently of creation (create=%s)', async (canCreate) => {
    const context = { serverIdentityId: 'srv_sdk', accountId: self.accountId, tokenId: TOKEN_ID,
      contentPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9/AsrhtHHw=' };
    const accountKey = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
    const wrappingSecret = new Uint8Array(32).fill(7);
    const token = formatAccountApiTokenCredentialV1({ bearer: TOKEN,
      wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
      serverIdentityId: context.serverIdentityId, accountId: context.accountId,
      contentPublicKey: context.contentPublicKey });
    const encryptionAccess = wrapApiTokenEncryptionAccessV1({ context, wrappingSecret,
      contentPrivateKey: accountKey, randomBytes: (length) => new Uint8Array(length).fill(3) });
    const listResult = { queryVersion: 1, sessions: [], nextCursor: null, hasNext: false,
      attentionNextCursor: null, attentionHasNext: false };
    const sessionList = vi.fn(async () => listResult);
    const executor = createActionExecutor({ sessionList } as unknown as ActionExecutorDeps);
    const requests: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
      if (url.pathname.endsWith('/self')) return json({ ...self, accountEncryptionMode: 'e2ee',
        grant: { ...grant, create: canCreate ? grant.create : null },
        embedConfig: { ...config, newChat: { enabled: canCreate } } });
      if (url.pathname.endsWith('/encryption-access')) {
        return json({ v: 1, accountId: context.accountId, tokenId: context.tokenId, encryptionAccess });
      }
      if (url.pathname === '/v1/machines') return json([]);
      const request = ExternalActionRequestEnvelopeV2Schema.parse(JSON.parse(String(options.body)));
      expect(request.target).toEqual({ kind: 'machine', machineId: grant.create.machineId });
      if (request.target === undefined) throw new Error('expected Machine-bound E2EE request');
      const binding = { serverIdentityId: context.serverIdentityId, accountId: context.accountId,
        credentialId: context.tokenId, actionId: 'session.list' as const, requestId: request.requestId,
        target: request.target };
      const opened = openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request, binding, material: { type: 'dataKey', machineKey: accountKey } });
      expect(opened).not.toBeNull();
      requests.push(String(options.body));
      const execution = await executor.execute('session.list', opened!.input, {
        surface: 'api', authority: 'account_automation', serverId: context.serverIdentityId,
        externalActionTarget: binding.target,
      });
      return json(prepareExternalActionResponseV2({ binding, request,
        material: { type: 'dataKey', machineKey: accountKey },
        randomBytes: (length) => new Uint8Array(length).fill(4),
        executedMachineId: grant.create.machineId, execution }).response);
    }));
    const client = connect({ endpoint: 'https://happier.example', token });
    try {
      await expect(client.embed.listSessions({}, canCreate ? undefined : {
        target: { kind: 'machine', machineId: grant.create.machineId },
      })).resolves.toEqual(listResult);
      expect(sessionList).toHaveBeenCalledWith(expect.objectContaining({ query: expect.objectContaining({
        folderIds: ['leads'], tagIds: { include: ['hot', 'inbound'], exclude: [] },
      }) }));
      expect(requests.join('')).not.toContain('leads');
      expect(requests.join('')).not.toContain('inbound');
      expect(requests).toHaveLength(1);
      if (!canCreate) {
        await expect(client.embed.createSession()).rejects.toMatchObject({ code: 'create_not_granted' });
        expect(requests).toHaveLength(1);
      }
    } finally { await client.close(); }
  });

  it('reuses the spawn owner and its retry identity with all grant bounds', async () => {
    const spawns: Array<Record<string, unknown>> = [];
    const model = { agentTargetKey: grant.create.agentTargetKey, providerConnectionId: null, modelId: 'model-safe' };
    const nativeDefault = { ...model, modelId: 'default' };
    const otherAgentModel = {
      agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'codex-default',
    };
    let refuseInitialInput = false;
    vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
      if (url.pathname.endsWith('/self')) return json({ ...self, grant: { ...grant, models: [otherAgentModel, nativeDefault, model] },
        embedConfig: { ...config, newChat: { enabled: false } } });
      const body = JSON.parse(String(options.body)) as Record<string, unknown>;
      const actionId = url.pathname.split('/').at(-1);
      let result: unknown;
      // The embed's creation grant permits spawn, not unrelated Agent discovery.
      // Its qualified target already supplies the identity; the real spawn owner
      // remains responsible for installed/enabled admission.
      if (actionId === 'agents.backends.list') return new Response(
        JSON.stringify({ error: 'credential_scope_denied' }), { status: 403 },
      );
      else {
        spawns.push(body);
        result = { type: 'success', disposition: spawns.length === 1 ? 'created' : 'rejoined',
          sessionId: 'session-1', executionTarget: { serverId: 'home', machineId: 'machine-1' },
          organizationPlacement: { sectionId: 'leads', tagIds: ['inbound', 'hot'] }, initialInput: refuseInitialInput
            ? { status: 'rejected', code: 'session_input_archived' } : { status: 'accepted', localId: 'first' } };
      }
      return json({ v: 1, actionId, requestId: body.requestId, execution: { ok: true, result } });
    }));
    const client = connect({ endpoint: 'https://happier.example', token: TOKEN });
    try {
      const input = { title: 'Lead', initialMessage: 'Analyse this lead', permissionMode: 'bypassPermissions' as const };
      const started = await client.embed.createSession(input, { requestId: 'lead-creation' });
      const rejoined = await client.embed.createSession(input, { requestId: started.requestId });
      expect(started.requestId).toBe('lead-creation');
      expect(rejoined).toMatchObject({ id: started.id, requestId: started.requestId });
      expect(spawns[0]).toEqual({ v: 1, requestId: 'lead-creation', target: { kind: 'machine', machineId: 'machine-1' },
        input: { directory: { kind: 'managed' },
          organizationPlacement: { sectionId: 'leads', tagIds: ['inbound', 'hot'] }, permissionMode: 'default', connectedServices,
          modelSelection: { v: 1, ref: model, updatedAt: 0 },
          title: 'Lead', initialInput: { text: 'Analyse this lead' },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } });
      expect(spawns[1]).toEqual(spawns[0]);
      refuseInitialInput = true;
      await expect(client.embed.createSession(input, { requestId: 'another-lead' })).rejects.toMatchObject({
        name: 'HappierSessionInitialInputError', requestId: 'another-lead',
        session: { id: 'session-1', requestId: 'another-lead' },
        result: { initialInput: { status: 'rejected', code: 'session_input_archived' } } });
    } finally { await client.close(); }
  });

  it('carries the closed Session spawn admission projection beside an encrypted embed create', async () => {
    const context = { serverIdentityId: 'srv_sdk', accountId: self.accountId, tokenId: TOKEN_ID,
      contentPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9/AsrhtHHw=' };
    const accountKey = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
    const wrappingSecret = new Uint8Array(32).fill(7);
    const token = formatAccountApiTokenCredentialV1({ bearer: TOKEN,
      wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
      serverIdentityId: context.serverIdentityId, accountId: context.accountId,
      contentPublicKey: context.contentPublicKey });
    const encryptionAccess = wrapApiTokenEncryptionAccessV1({ context, wrappingSecret,
      contentPrivateKey: accountKey, randomBytes: (length) => new Uint8Array(length).fill(3) });
    let admission: unknown;
    let refuseCreate = false;
    vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
      if (url.pathname.endsWith('/self')) return json({ ...self, accountEncryptionMode: 'e2ee' });
      if (url.pathname.endsWith('/encryption-access')) {
        return json({ v: 1, accountId: context.accountId, tokenId: context.tokenId, encryptionAccess });
      }
      if (url.pathname === '/v1/machines') return json([]);
      if (refuseCreate) return json({ error: 'credential_scope_denied', diagnostic: {
        admissionStage: 'execution_authorization', grantReason: 'create_not_granted',
      } }, 403);
      const request = ExternalActionRequestEnvelopeV2Schema.parse(JSON.parse(String(options.body)));
      admission = request.sessionSpawnAdmission;
      const binding = { serverIdentityId: context.serverIdentityId, accountId: context.accountId,
        credentialId: context.tokenId, actionId: 'session.spawn_new' as const,
        requestId: request.requestId, target: request.target! };
      const result = { type: 'success' as const, disposition: 'created' as const,
        sessionId: 'session-created', executionTarget: { serverId: context.serverIdentityId, machineId: 'machine-1' },
        organizationPlacement: { sectionId: 'leads', tagIds: ['inbound', 'hot'] },
        initialInput: { status: 'notRequested' as const } };
      return json(prepareExternalActionResponseV2({ binding, request,
        material: { type: 'dataKey', machineKey: accountKey },
        randomBytes: (length) => new Uint8Array(length).fill(4),
        executedMachineId: 'machine-1', execution: { ok: true, result } }).response);
    }));
    const client = connect({ endpoint: 'https://happier.example', token });
    try {
      await expect(client.embed.createSession({}, { requestId: 'encrypted-lead-create' }))
        .resolves.toMatchObject({ id: 'session-created' });
      expect(admission).toEqual({
        executionTarget: { serverId: context.serverIdentityId, machineId: 'machine-1' },
        directory: { kind: 'managed' },
        organizationPlacement: { folderId: 'leads', tagIds: ['inbound', 'hot'] },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        permissionMode: 'default', connectedServices,
      });
      refuseCreate = true;
      await expect(client.embed.createSession({}, { requestId: 'refused-encrypted-lead-create' }))
        .rejects.toMatchObject({ code: 'credential_scope_denied', details: {
          admissionStage: 'execution_authorization', grantReason: 'create_not_granted',
        } });
    } finally { await client.close(); }
  });

  it('surfaces a typed spawn failure with the caller request identity', async () => {
    const launchError = { kind: 'launch_error' as const, code: 'agent_signed_out',
      message: 'Sign in to the Agent on the target Machine. If using Connected Accounts, select a Connected Account profile for this Session or recipe, or configure an Account default profile before retrying.' };
    vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
      if (url.pathname.endsWith('/self')) return json(self);
      const body = JSON.parse(String(options.body)) as { requestId: string };
      return json({ v: 1, actionId: 'session.spawn_new', requestId: body.requestId, execution: { ok: true,
        result: { type: 'error', code: 'agent_signed_out', agentId: 'claude', retryable: false, launchError } } });
    }));
    const client = connect({ endpoint: 'https://happier.example', token: TOKEN });
    try {
      const failure = await client.embed.createSession({}, { requestId: 'lead-creation-failed' })
        .then(() => null, (error: unknown) => error);
      expect(failure).toMatchObject({ name: 'HappierSessionSpawnError', requestId: 'lead-creation-failed',
        result: { type: 'error', code: 'agent_signed_out', launchError } });
      expect((failure as Error).message).toContain('requestId=lead-creation-failed');
    } finally { await client.close(); }
  });

  it('refuses unavailable creation and disabled new chats without minting a child', async () => {
    let currentSelf: unknown = { ...self, grant: { ...grant, create: null,
      actions: { ...grant.actions, ids: ['session.model.set'] } } };
    const fetchBoundary = vi.fn(async () => json(currentSelf));
    vi.stubGlobal('fetch', fetchBoundary);
    const client = connect({ endpoint: 'https://happier.example', token: TOKEN });
    try {
      const input = { embedPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9_AsrhtHHw', expiresInSeconds: 900 };
      await expect(client.embed.createSession({})).rejects.toMatchObject({ code: 'create_not_granted' });
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({ code: 'create_not_granted' });
      currentSelf = { ...self, embedConfig: { ...config, newChat: { enabled: false } } };
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({ code: 'new_chat_disabled' });
      currentSelf = { ...self, grant: { ...grant, targets: { sessions: ['existing-session'], machines: [] } } };
      await expect(client.embed.createSession({})).rejects.toMatchObject({ code: 'create_not_granted' });
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({ code: 'create_not_granted' });
      expect(fetchBoundary.mock.calls).toHaveLength(5);
    } finally { await client.close(); }
  });

  it('passes a server attribution refusal through with no revoke or session read', async () => {
    const paths: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: URL) => {
      paths.push(url.pathname);
      return url.pathname.endsWith('/self') ? json(self) : json({ error: 'api_token_child_invalid' }, 400);
    }));
    const client = connect({ endpoint: 'https://happier.example', token: TOKEN });
    try {
      await expect(client.embed.createCredential({ sessionId: 'session-1',
        embedPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9_AsrhtHHw',
        expiresInSeconds: 900, requireCreatedBy: TOKEN_ID })).rejects.toMatchObject({
        code: 'api_token_child_invalid', status: 400 });
      // The embed flow forwards its already-read Account mode to child creation without a second /self read.
      expect(paths).toEqual(['/v1/auth/api-tokens/self', '/v1/auth/api-tokens/children/create']);
    } finally { await client.close(); }
  });

  it.each([
    { controls: [], permission: false, model: false },
    { controls: ['session.permission_mode.set'], permission: true, model: false },
    { controls: ['session.model.set'], permission: false, model: true },
    { controls: ['session.permission_mode.set', 'session.model.set'], permission: true, model: true },
  ])('seals only granted current controls ($controls) and bounded input for an E2EE frame', async ({ controls, permission, model }) => {
    const accountSeed = new Uint8Array(32).fill(19);
    const accountKey = deriveBoxSecretKeyFromSeed(accountSeed);
    const wrappingSecret = new Uint8Array(32).fill(7);
    const frameKey = new Uint8Array(32).fill(23);
    const dataKey = new Uint8Array(32).fill(29);
    const context = { serverIdentityId: 'srv_embed', accountId: self.accountId, tokenId: TOKEN_ID,
      contentPublicKey: encodeBase64(deriveBoxPublicKeyFromSeed(accountSeed), 'base64') };
    const hapc = formatAccountApiTokenCredentialV1({
      bearer: `hap_v1_${TOKEN_ID}_${encodeBase64(new Uint8Array(32).fill(8), 'base64url')}`,
      serverIdentityId: context.serverIdentityId, accountId: context.accountId, contentPublicKey: context.contentPublicKey,
      wrappingSecret: encodeBase64(wrappingSecret, 'base64url') });
    const randomness = (length: number) => new Uint8Array(length).fill(31);
    const encryptionAccess = wrapApiTokenEncryptionAccessV1({ context, wrappingSecret,
      contentPrivateKey: accountKey, randomBytes: randomness });
    const modelOverrideV1 = { v: 1, updatedAt: 123, modelId: 'model-safe' };
    const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'dataKey', machineKey: accountKey },
      ownerMetadata: SessionOwnerMetadataV1Schema.parse({ v: 1, nativeSession: { claudeSessionId: 'private-native-id' },
        runtime: { modelOverrideV1, permissionMode: 'read-only', permissionModeUpdatedAt: 321,
          archiveReason: 'private archive reason' } }), randomBytes: randomness });
    let session = V2SessionByIdResponseSchema.parse({ session: { ...plainSession,
      metadataLayoutVersion: 1, share: null, encryptionMode: 'e2ee', ownerMetadata,
      dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey,
        recipientPublicKey: deriveBoxPublicKeyFromSeed(accountSeed), randomBytes: randomness }), 'base64') } }).session;
    let bootstraps = 0;
    const paths: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
      paths.push(url.pathname);
      if (url.pathname.endsWith('/self')) return json({ ...self, accountEncryptionMode: 'e2ee',
        grant: { ...grant, actions: { ...grant.actions, ids: ['session.spawn_new', ...controls] } } });
      if (url.pathname.endsWith('/children/create')) return mintResponse(JSON.parse(String(options.body)) as Record<string, unknown>);
      if (url.pathname.endsWith('/children/revoke')) return json({ revoked: true });
      if (url.pathname.endsWith('/encryption-access')) {
        bootstraps++;
        return json({ v: 1, accountId: context.accountId, tokenId: TOKEN_ID, encryptionAccess });
      }
      return json({ session });
    }));
    const client = connect({ endpoint: 'https://happier.example', token: hapc });
    try {
      const standaloneEnvelope = session.dataEncryptionKey;
      for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt === 1) session = { ...session, ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          material: { type: 'dataKey', machineKey: accountKey }, randomBytes: randomness,
          ownerMetadata: SessionOwnerMetadataV1Schema.parse({ v: 1, runtime: {
            modelOverrideV1: { ...modelOverrideV1, modelId: 'renewed-model', updatedAt: 456 },
            permissionMode: 'default', permissionModeUpdatedAt: 654,
          } }),
        }) };
        if (attempt === 2) session = { ...session, encryptionMode: 'plain', dataEncryptionKey: null };
        if (attempt === 3) {
          const { ownerMetadata: _ownerMetadata, ...layoutZero } = session;
          session = V2SessionByIdResponseSchema.parse({ session: { ...layoutZero, metadataLayoutVersion: 0,
            encryptionMode: 'e2ee', dataEncryptionKey: standaloneEnvelope } }).session;
        }
        const issued = await client.embed.createCredential({ sessionId: session.id, expiresInSeconds: 900,
          embedPublicKey: encodeBase64(deriveBoxPublicKeyFromSeed(frameKey), 'base64url') });
        if (attempt === 2) expect(issued.sessionKey).toBeUndefined();
        else expect(openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(issued.sessionKey!, 'base64'),
          recipientSecretKeyOrSeed: frameKey })).toEqual(dataKey);
        if (attempt === 3) {
          expect(issued.sessionOptions).toBeUndefined();
          continue;
        }
        const plaintext = openBoxBundle({ bundle: decodeBase64(issued.sessionOptions!, 'base64url'),
          recipientSecretKeyOrSeed: frameKey });
        expect(plaintext).not.toBeNull();
        expect(EmbedSessionOptionsV1Schema.parse(JSON.parse(new TextDecoder().decode(plaintext!)))).toEqual({
          v: 1, sessionId: session.id, owner: {
            ...(model ? { modelOverrideV1: attempt === 0 ? modelOverrideV1
              : { ...modelOverrideV1, modelId: 'renewed-model', updatedAt: 456 } } : {}),
            ...(permission ? { permissionMode: attempt === 0 ? 'read-only' : 'default',
              permissionModeUpdatedAt: attempt === 0 ? 321 : 654 } : {}),
          } });
      }
      expect(bootstraps).toBe(1);
      expect(paths.some((path) => path.endsWith('/revoke'))).toBe(false);
      session = { ...session, metadataLayoutVersion: 1, ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(43) },
        ownerMetadata: SessionOwnerMetadataV1Schema.parse({ v: 1 }), randomBytes: randomness }) };
      await expect(client.embed.createCredential({ sessionId: session.id, expiresInSeconds: 900,
        embedPublicKey: encodeBase64(deriveBoxPublicKeyFromSeed(frameKey), 'base64url') }))
        .rejects.toMatchObject({ code: 'session_options_unavailable' });
      expect(paths.at(-1)).toBe('/v1/auth/api-tokens/children/revoke');
    } finally { await client.close(); }
  });

  it('fails unavailable E2EE key and credential material closed without treating the row as plain', async () => {
    let session: unknown = { ...plainSession, encryptionMode: 'e2ee' };
    let accountEncryptionMode: 'plain' | 'e2ee' = 'e2ee';
    const activeChildren = new Set<string>();
    vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
      if (url.pathname.endsWith('/self')) return json({ ...self, accountEncryptionMode });
      if (url.pathname.endsWith('/children/create')) {
        const body = JSON.parse(String(options.body)) as Record<string, unknown>;
        activeChildren.add(String(body.tokenId));
        return mintResponse(body);
      }
      if (url.pathname.endsWith('/children/revoke')) {
        activeChildren.delete(String((JSON.parse(String(options.body)) as Record<string, unknown>).tokenId));
        return json({ revoked: true });
      }
      return json({ session });
    }));
    const client = connect({ endpoint: 'https://happier.example', token: TOKEN });
    try {
      const input = { sessionId: 'session-1', expiresInSeconds: 900,
        embedPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9_AsrhtHHw' };
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({ code: 'session_key_not_transferable' });
      session = { ...plainSession, encryptionMode: 'e2ee', dataEncryptionKey: 'invalid-envelope' };
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({ code: 'session_key_not_transferable' });
      session = { ...plainSession, encryptionMode: 'e2ee', dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
        purpose: 'session',
        suite: 'legacy',
        dataKey: new Uint8Array(32).fill(29), recipientPublicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(19)),
        randomBytes: (length) => new Uint8Array(length).fill(31),
      }), 'base64') };
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({ code: 'encryption_credential_required' });
      session = { ...plainSession, encryptionMode: undefined };
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({ code: 'invalid_session_snapshot' });
      session = plainSession;
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({ code: 'encryption_credential_required' });
      accountEncryptionMode = 'plain';
      session = { ...plainSession, encryptionMode: 'e2ee' };
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({ code: 'account_mode_mismatch' });
      expect(activeChildren.size).toBe(0);
    } finally { await client.close(); }
  });
});
