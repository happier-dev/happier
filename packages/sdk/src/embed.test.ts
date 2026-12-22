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
import {
  AccountApiTokenSelfV1Schema, formatAccountApiTokenCredentialV1,
} from '@happier-dev/protocol/auth/accountApiTokens';
import {
  createActionExecutor,
  deriveBoxPublicKeyFromSeed, openBoxBundle, openEncryptedDataKeyEnvelopeV1,
  ExternalActionRequestEnvelopeV2Schema, openExternalActionRequestV2,
  prepareExternalActionResponseV2,
  sealEncryptedDataKeyEnvelopeV1, wrapApiTokenEncryptionAccessV1, V2SessionByIdResponseSchema,
} from '@happier-dev/protocol';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveBoxSecretKeyFromSeed, openBoxBundleWithSecretKey } from '@happier-dev/protocol/crypto/boxBundle';
import { sealSessionOwnerMetadataEnvelopeV1, SessionOwnerMetadataV1Schema } from '@happier-dev/protocol/sessions';
import { SessionSharedMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { buildEmbedParentGrantV1, EmbedSessionOptionsV1Schema, EmbedSessionKeyV1Schema, projectEmbedCredentialV1 } from '@happier-dev/protocol/embed';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { PrivateLabelStoredV1Schema } from '@happier-dev/protocol/crypto/privateLabelV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { projectVerifiedOtherResourceRecipientV1, resolveVerifiedResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { createSessionContentEncryption } from './live/openSessionDataKey.js';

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

async function createChildLabelRecipientFixture(accountId = self.accountId, homeId = 'srv_embed') {
  const proof = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
    homeId, accountId, recoverySecret: new Uint8Array(32).fill(37),
    randomBytes: length => crypto.getRandomValues(new Uint8Array(length)),
  });
  const recipient = projectVerifiedOtherResourceRecipientV1(proof.binding);
  return { publicKey: encodeBase64(recipient.publicKey, 'base64'), bindingFingerprint: recipient.bindingFingerprint };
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
    const requests: Array<{ path: string; search: string; body?: Record<string, unknown> }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
      const path = url.pathname;
      const body = options.body ? JSON.parse(String(options.body)) as Record<string, unknown> : undefined;
      requests.push({ path, search: url.search, body });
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
      expect(projectEmbedCredentialV1(created)).toEqual({ token: created.token, expiresAt: created.expiresAt });
      const sessionMint = requests.find((r) => r.path.endsWith('/children/create'))?.body;
      expect(sessionMint?.requireCreatedByChildTokenId).toBe(TOKEN_ID);
      expect(sessionMint?.grant).toEqual({ ...grant, actions: {
        families: ['session_transcripts', 'messaging'], ids: ['session.model.set'] },
        targets: { sessions: ['session-1'], machines: [] }, create: null });
      requests.length = 0;
      const newChat = await client.embed.createCredential({
        embedPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9_AsrhtHHw', expiresInSeconds: 900 });
      expect(newChat.tokenId).toEqual(expect.any(String));
      expect(requests.filter(request => request.path.endsWith('/self')).map(request => request.search))
        .toEqual(['']);
      const newChatMint = requests.find(request => request.path.endsWith('/children/create'))?.body;
      expect(newChatMint?.label).toEqual({ content: { t: 'plain', v: 'Embed new chat' }, recipients: [] });
      expect(newChatMint?.grant).toEqual({
        ...grant, actions: { families: [], ids: ['session.spawn_new'] }, approve: false,
        targets: { sessions: [], machines: ['machine-1'] } });
      expect(requests.some((r) => r.path.endsWith('/revoke'))).toBe(false);
    } finally { await client.close(); }
  });

  it('uses the child-mint self lookup for the E2EE label and preserves Home projection refusal', async () => {
    const childLabelRecipient = await createChildLabelRecipientFixture();
    const paths: string[] = [];
    const e2ee = { ...self, accountEncryptionMode: 'e2ee' };
    let refuseProjection = false;
    let minted: unknown;
    vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
      const path = url.pathname + url.search;
      paths.push(path);
      if (path === '/v1/auth/api-tokens/self') return json(e2ee);
      if (path === '/v1/auth/api-tokens/self?recipient=embed-child-label') {
        if (refuseProjection) return json({ error: 'api_token_encryption_not_ready' }, 409);
        return json({ ...e2ee, childLabelRecipient });
      }
      if (path === '/v1/auth/api-tokens/children/create') {
        const body = JSON.parse(String(options.body)) as Record<string, unknown>;
        minted = body.label;
        return mintResponse(body);
      }
      if (path === '/v2/sessions/session-1') return json({ session: plainSession });
      if (path.endsWith('/children/revoke')) return json({ revoked: true });
      throw new Error(`Unexpected Embed label request: ${path}`);
    }));
    const client = connect({ endpoint: 'https://happier.example', token: TOKEN });
    const input = { sessionId: plainSession.id, embedPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9_AsrhtHHw', expiresInSeconds: 900 };
    try {
      const parentLookups = ['/v1/auth/api-tokens/self', '/v1/auth/api-tokens/self?recipient=embed-child-label'];
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({ code: 'encryption_credential_required' });
      expect(paths).toEqual([...parentLookups, '/v1/auth/api-tokens/children/create',
        '/v2/sessions/session-1', '/v1/auth/api-tokens/children/revoke']);
      expect(PrivateLabelStoredV1Schema.parse(minted)).toMatchObject({
        content: { t: 'encrypted' },
        recipients: [{ accountId: self.accountId, envelope: { recipientContentPublicKeyFingerprint: childLabelRecipient.bindingFingerprint } }],
      });

      // Exercise the HTTP refusal contract independently of Account enrollment fixtures.
      paths.length = 0;
      refuseProjection = true;
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({
        code: 'api_token_encryption_not_ready', status: 409,
      });
      expect(paths).toEqual(parentLookups);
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

  it('refuses an encrypted new chat before issuing a frame child', async () => {
    const childLabelRecipient = await createChildLabelRecipientFixture();
    const embedConfig = { ...config, v: 1 as const, newChat: { enabled: true as const } };
    const encryptedParent = AccountApiTokenSelfV1Schema.parse({ ...self, accountEncryptionMode: 'e2ee', embedConfig,
      grant: buildEmbedParentGrantV1({
        send: true, approve: true, changeModel: false, models: null,
        permissionModes: ['default'], sites: grant.origins,
        create: { ...grant.create, directory: 'managed' },
      }, embedConfig) });
    const mint = vi.fn((options: RequestInit) => mintResponse(JSON.parse(String(options.body))));
    vi.stubGlobal('fetch', async (url: URL, options: RequestInit) => {
      if (url.pathname.endsWith('/children/create')) return mint(options);
      if (url.pathname.endsWith('/self')) {
        return json(url.search ? { ...encryptedParent, childLabelRecipient } : encryptedParent);
      }
      throw new Error('Unexpected request in the new-chat fixture');
    });
    const client = connect({ endpoint: 'https://happier.example', token: TOKEN });
    try {
      const outcome = await client.embed.createCredential({
        embedPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9_AsrhtHHw', expiresInSeconds: 900,
      }).then(
        () => 'issued',
        (error: unknown) => error instanceof Error && 'code' in error ? error.code : 'unexpected_error',
      );
      expect(outcome).toBe('session_key_not_transferable');
      expect(mint).not.toHaveBeenCalled();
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
    const metadata = await createSessionContentEncryption(dataKey).encryptRaw(SessionSharedMetadataV1Schema.parse({ v: 1 }));
    const childLabelRecipient = await createChildLabelRecipientFixture(context.accountId, context.serverIdentityId);
    let session = V2SessionByIdResponseSchema.parse({ session: { ...plainSession, metadata,
      metadataLayoutVersion: 1, share: null, encryptionMode: 'e2ee', ownerMetadata,
      dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey,
        recipientPublicKey: deriveBoxPublicKeyFromSeed(accountSeed), randomBytes: randomness }), 'base64') } }).session;
    let bootstraps = 0;
    const paths: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
      paths.push(url.pathname);
      if (url.pathname.endsWith('/self')) return json({ ...self, accountEncryptionMode: 'e2ee',
        grant: { ...grant, actions: { ...grant.actions, ids: ['session.spawn_new', ...controls] } },
        ...(url.searchParams.get('recipient') === 'embed-child-label' ? { childLabelRecipient } : {}),
      });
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
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt === 1) session = { ...session, ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          material: { type: 'dataKey', machineKey: accountKey }, randomBytes: randomness,
          ownerMetadata: SessionOwnerMetadataV1Schema.parse({ v: 1, runtime: {
            modelOverrideV1: { ...modelOverrideV1, modelId: 'renewed-model', updatedAt: 456 },
            permissionMode: 'default', permissionModeUpdatedAt: 654,
          } }),
        }) };
        if (attempt === 2) session = { ...session, encryptionMode: 'plain', dataEncryptionKey: null };
        const issuance = client.embed.createCredential({ sessionId: session.id, expiresInSeconds: 900,
          embedPublicKey: encodeBase64(deriveBoxPublicKeyFromSeed(frameKey), 'base64url') });
        await expect(issuance.then(() => undefined)).resolves.toBeUndefined();
        const issued = await issuance;
        if (attempt === 2) expect(issued.sessionKey).toBeUndefined();
        else expect(openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(issued.sessionKey!, 'base64'),
          recipientSecretKeyOrSeed: frameKey })).toEqual(dataKey);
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
      const { ownerMetadata: _ownerMetadata, ...layoutZero } = session;
      session = V2SessionByIdResponseSchema.parse({ session: { ...layoutZero, metadataLayoutVersion: 0,
        encryptionMode: 'e2ee', dataEncryptionKey: standaloneEnvelope } }).session;
      const input = { sessionId: session.id, expiresInSeconds: 900,
        embedPublicKey: encodeBase64(deriveBoxPublicKeyFromSeed(frameKey), 'base64url') };
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({ code: 'session_key_not_transferable' });
      expect(paths.at(-1)).toBe('/v1/auth/api-tokens/children/revoke');
      session = { ...session, metadataLayoutVersion: 1, ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(43) },
        ownerMetadata: SessionOwnerMetadataV1Schema.parse({ v: 1 }), randomBytes: randomness }) };
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({ code: 'session_options_unavailable' });
      expect(paths.at(-1)).toBe('/v1/auth/api-tokens/children/revoke');
    } finally { await client.close(); }
  });

  it.each(['legacy', 'self', 'other'] as const)(
    'renews a supported %s envelope or preserves the scoped refusal', async (suite) => {
      const current = suite !== 'legacy';
      const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
      const accountSeed = new Uint8Array(32).fill(19);
      const accountKey = deriveBoxSecretKeyFromSeed(accountSeed);
      const frameSeed = new Uint8Array(32).fill(23);
      const frameSecret = deriveBoxSecretKeyFromSeed(frameSeed);
      const dataKey = new Uint8Array(32).fill(29);
      const wrappingSecret = new Uint8Array(32).fill(7);
      const recoverySecret = new Uint8Array(32).fill(37);
      const contentRoot = deriveAccountContentRootV2(recoverySecret);
      const context = { serverIdentityId: 'srv_embed', accountId: self.accountId, tokenId: TOKEN_ID,
        contentPublicKey: encodeBase64(deriveBoxPublicKeyFromSeed(accountSeed), 'base64') };
      const proof = current ? await createFirstAccountPqEnrollmentFromRecoverySecretV1({
        homeId: context.serverIdentityId, accountId: context.accountId, recoverySecret, randomBytes,
      }) : undefined;
      // Restricted Embed parents receive v1 content access from Settings.
      const token = formatAccountApiTokenCredentialV1({ bearer: TOKEN,
        serverIdentityId: context.serverIdentityId, accountId: context.accountId, contentPublicKey: context.contentPublicKey,
        wrappingSecret: encodeBase64(wrappingSecret, 'base64url') });
      const encryptionAccess = wrapApiTokenEncryptionAccessV1({ context, wrappingSecret, contentPrivateKey: accountKey, randomBytes });

      let persistedKey: string;
      if (suite === 'other') {
        if (!proof) throw new Error('Expected the addressed owner enrollment');
        const recipient = await resolveVerifiedResourceRecipientV1({ homeId: context.serverIdentityId,
          accountId: context.accountId, signedXWingRecipient: proof, recipientEd25519Pk: proof.binding.ed25519Pk });
        if (!recipient) throw new Error('Fixture enrollment did not verify');
        persistedKey = (await sealAccountRecipientDataKey({ purpose: 'session', dataKey,
          recipient: { kind: 'other', recipient }, randomBytes })).encryptedDataKey;
      } else {
        persistedKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1(suite === 'self'
          ? { suite, purpose: 'session', dataKey, contentRoot, randomBytes }
          : { suite, purpose: 'session', dataKey, recipientPublicKey: deriveBoxPublicKeyFromSeed(accountSeed), randomBytes }), 'base64');
      }
      const material = { type: 'dataKey' as const, machineKey: accountKey, ...(current ? { contentRoot } : {}) };
      const ownerMetadata = (modelId: string, updatedAt: number) => sealSessionOwnerMetadataEnvelopeV1({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: current ? 1 : null }), material,
        ownerMetadata: SessionOwnerMetadataV1Schema.parse({ v: 1,
          nativeSession: { claudeSessionId: 'owner-only' },
          runtime: { modelOverrideV1: { v: 1, modelId, updatedAt }, permissionMode: 'read-only' } }), randomBytes,
      });
      const embedConfig = { ...config, v: 1 as const, newChat: null };
      const parent = AccountApiTokenSelfV1Schema.parse({ ...self, accountEncryptionMode: 'e2ee', embedConfig,
        grant: buildEmbedParentGrantV1({ send: false, approve: false, changeModel: true, models: null,
          permissionModes: null, sites: grant.origins, create: null }, embedConfig) });
      const input = { sessionId: plainSession.id, expiresInSeconds: 900,
        embedPublicKey: encodeBase64(deriveBoxPublicKeyFromSeed(frameSeed), 'base64url') };
      const message = { role: 'user', content: 'stored before either frame credential' };
      const sessionContent = createSessionContentEncryption(dataKey);
      const ciphertext = await sessionContent.encryptRaw(message);
      const sharedMetadata = SessionSharedMetadataV1Schema.parse({ v: 1 });
      let metadata = await sessionContent.encryptRaw(sharedMetadata);
      let metadataLayoutVersion: 0 | 1 = 1;
      const activeChildren = new Set<string>();
      let revokeUnavailable = false;
      let modelId = 'before-refresh';
      let updatedAt = 123;
      const labelRecipient = await createChildLabelRecipientFixture();
      vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
        if (url.pathname.endsWith('/self')) {
          return json(url.searchParams.has('recipient') ? { ...parent, childLabelRecipient: labelRecipient } : parent);
        }
        if (url.pathname.endsWith('/children/create')) {
          const request = JSON.parse(String(options.body)) as Record<string, unknown>;
          expect(request.grant).toMatchObject({ targets: { sessions: [plainSession.id], machines: [] }, create: null });
          activeChildren.add(String(request.tokenId));
          return mintResponse(request);
        }
        if (url.pathname.endsWith('/children/revoke')) {
          if (revokeUnavailable) return json({ error: 'internal_error' }, 500);
          const request = JSON.parse(String(options.body)) as { tokenId: string };
          return json({ revoked: activeChildren.delete(request.tokenId) });
        }
        if (url.pathname.endsWith('/encryption-access')) {
          return json({ v: 1, accountId: context.accountId, tokenId: TOKEN_ID, encryptionAccess });
        }
        return json(V2SessionByIdResponseSchema.parse({ session: { ...plainSession, metadata, metadataLayoutVersion, share: null,
          encryptionMode: 'e2ee', dataEncryptionKey: persistedKey,
          ...(metadataLayoutVersion === 1 ? { ownerMetadata: ownerMetadata(modelId, updatedAt) } : {}) } }));
      }));
      const { embed, close } = connect({ endpoint: 'https://happier.example', token });
      try {
        if (suite !== 'legacy') {
          const attempt = () => embed.createCredential(input).then(
            () => 'opened',
            (error: unknown) => error instanceof Error && 'code' in error ? error.code : 'unexpected_error',
          );
          expect(await attempt()).toBe('api_token_content_reissue_required');
          expect(await attempt()).toBe('api_token_content_reissue_required');
          expect(activeChildren.size).toBe(0);
          revokeUnavailable = true;
          await expect(embed.createCredential(input)).rejects.toMatchObject({
            code: 'api_token_content_reissue_required',
            cause: expect.any(AggregateError),
          });
          return;
        }
        const issuedTokenIds: string[] = [];
        for (const model of ['before-refresh', 'after-refresh']) {
          modelId = model;
          updatedAt += 1;
          const issued = await embed.createCredential(input);
          expect(issuedTokenIds).not.toContain(issued.tokenId);
          issuedTokenIds.push(issued.tokenId);
          const bridge = projectEmbedCredentialV1(issued);
          expect(bridge.sessionKey !== persistedKey).toBe(true);
          const openedKey = openEncryptedDataKeyEnvelopeV1({
            envelope: decodeBase64(EmbedSessionKeyV1Schema.parse(bridge.sessionKey), 'base64'),
            recipientSecretKeyOrSeed: frameSecret,
          });
          if (!openedKey) throw new Error('The frame could not open the bridge key');
          try {
            await expect(createSessionContentEncryption(openedKey).decryptRaw(ciphertext)).resolves.toEqual(message);
          } finally { openedKey.fill(0); }
          const options = openBoxBundleWithSecretKey({ bundle: decodeBase64(bridge.sessionOptions!, 'base64url'),
            recipientSecretKey: frameSecret });
          if (!options) throw new Error('The frame could not open the bridge options');
          try {
            expect(EmbedSessionOptionsV1Schema.parse(JSON.parse(new TextDecoder().decode(options)))).toEqual({
              v: 1, sessionId: plainSession.id, owner: { modelOverrideV1: { v: 1, modelId, updatedAt } },
            });
          } finally { options.fill(0); }
        }
        const wrongSessionContent = createSessionContentEncryption(new Uint8Array(32).fill(41));
        const otherSessionMetadata = await wrongSessionContent.encryptRaw(sharedMetadata);
        const wrongMetadataShape = await sessionContent.encryptRaw({ v: 1, privateResource: 'not Session shared metadata' });
        for (const [layout, storedMetadata] of [
          [1, otherSessionMetadata],
          [1, wrongMetadataShape],
          [0, metadata],
        ] as const) {
          metadataLayoutVersion = layout;
          metadata = storedMetadata;
          const outcome = await embed.createCredential(input).then(() => 'issued', (error: unknown) => error);
          expect(outcome).toMatchObject({ code: 'session_key_not_transferable' });
          expect([...activeChildren]).toEqual(issuedTokenIds);
        }
      } finally { frameSecret.fill(0); await close(); }
    });

  it('fails unavailable E2EE key and credential material closed without treating the row as plain', async () => {
    let session: unknown = { ...plainSession, encryptionMode: 'e2ee' };
    let accountEncryptionMode: 'plain' | 'e2ee' = 'e2ee';
    const childLabelRecipient = await createChildLabelRecipientFixture();
    const activeChildren = new Set<string>();
    vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
      if (url.pathname.endsWith('/self')) return json({ ...self, accountEncryptionMode,
        ...(accountEncryptionMode === 'e2ee' && url.searchParams.get('recipient') === 'embed-child-label'
          ? { childLabelRecipient } : {}),
      });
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
