import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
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
  deriveBoxPublicKeyFromSeed, openEncryptedDataKeyEnvelopeV1,
  sealEncryptedDataKeyEnvelopeV1, V2SessionByIdResponseSchema,
} from '@happier-dev/protocol';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveBoxSecretKeyFromSeed } from '@happier-dev/protocol/crypto/boxBundle';
import { sealSessionOwnerMetadataEnvelopeV1, SessionOwnerMetadataV1Schema } from '@happier-dev/protocol/sessions';
import { SessionSharedMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { buildEmbedParentGrantV1, EmbedSessionKeyV1Schema, projectEmbedCredentialV1 } from '@happier-dev/protocol/embed';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { PrivateLabelStoredV1Schema } from '@happier-dev/protocol/crypto/privateLabelV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { verifyApiTokenChildStatementV1 } from '@happier-dev/protocol/auth/apiTokenChildStatementV1';
import { createApiTokenEmbedSessionRecipientV1, deriveApiTokenProofKeyPairV1 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createSessionEmbedRecipientContextV1, SESSION_DETAIL_EMBED_RECIPIENT_HEADER } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { createSessionContentEncryption } from './live/openSessionDataKey.js';

const FRAME_PUBLIC_KEY = encodeBase64(new Uint8Array(XWING_DRAFT11_PUBLIC_KEY_BYTES), 'base64url');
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
        embedPublicKey: FRAME_PUBLIC_KEY,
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
        embedPublicKey: FRAME_PUBLIC_KEY, expiresInSeconds: 900 });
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
    const input = { sessionId: plainSession.id, embedPublicKey: FRAME_PUBLIC_KEY, expiresInSeconds: 900 };
    try {
      const parentLookups = ['/v1/auth/api-tokens/self', '/v1/auth/api-tokens/self?recipient=embed-child-label'];
      // A plain Session carries no key, so its credential needs no encryption access.
      expect((await client.embed.createCredential(input)).sessionKey).toBeUndefined();
      expect(paths).toEqual([...parentLookups, '/v1/auth/api-tokens/children/create', '/v2/sessions/session-1']);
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

  it('keeps the encrypted listing page when individual titles are unavailable', async () => {
    const wrappingSecret = new Uint8Array(32).fill(7);
    const context = { serverIdentityId: 'srv_embed', accountId: self.accountId, tokenId: TOKEN_ID,
      contentPublicKey: encodeBase64(deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(19)), 'base64') };
    const token = formatAccountApiTokenCredentialV1({ bearer: TOKEN,
      serverIdentityId: context.serverIdentityId, accountId: context.accountId, contentPublicKey: context.contentPublicKey,
      wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
      permissionPublicKey: encodeBase64(new Uint8Array(32).fill(5), 'base64url') });
    const { publicKey: recipientPublicKey } = await createApiTokenEmbedSessionRecipientV1(wrappingSecret);
    const kem = await loadXWingDraft11();
    const dataKey = new Uint8Array(32).fill(29);
    const encryption = createSessionContentEncryption(dataKey);
    const makeSession = async (id: string, metadata: unknown, envelopeSessionId = id) => ({
      ...plainSession, id, encryptionMode: 'e2ee', metadataLayoutVersion: 1,
      share: { accessLevel: 'view', canApprovePermissions: false },
      metadata: await encryption.encryptRaw(metadata),
      dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'other', purpose: 'session', dataKey,
        recipientPublicKey, kem, randomBytes: length => crypto.getRandomValues(new Uint8Array(length)),
        context: createSessionEmbedRecipientContextV1({ ...context, sessionId: envelopeSessionId }) }), 'base64'),
    });
    const withTitle = { v: 1, summary: { text: 'Lead call', updatedAt: 1 } };
    const readable = await makeSession('readable', SessionSharedMetadataV1Schema.parse(withTitle));
    const locked = await makeSession('locked', withTitle, readable.id);
    const unknownMetadata = await makeSession('unknown-metadata', { ...withTitle, futureField: true });
    const reads = new Map([
      [readable.id, () => json({ session: readable })],
      [locked.id, () => json({ session: locked })],
      [unknownMetadata.id, () => json({ session: unknownMetadata })],
      ['limited', () => json({ error: 'rate_limit_exceeded' }, 429)],
      ['deleted', () => json({ error: 'not_found' }, 404)],
      ['withdrawn', () => json({ error: 'credential_scope_denied' }, 403)],
      ['key-pending', () => json({ error: 'session_key_pending' }, 409)],
    ]);
    const details: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
      if (url.pathname.endsWith('/self')) return json({ ...self, accountEncryptionMode: 'e2ee' });
      if (url.pathname.endsWith('/encryption-access')) {
        return json({ v: 1, accountId: context.accountId, tokenId: TOKEN_ID, encryptionAccess: {
          v: 3, serverIdentityId: context.serverIdentityId, contentPublicKey: context.contentPublicKey,
          embedSessionRecipientPublicKey: encodeBase64(recipientPublicKey, 'base64url'),
        } });
      }
      if (url.pathname === '/v2/sessions/query') {
        return json({ sessionIds: [...reads.keys()], nextCursor: 'next-page', hasNext: true });
      }
      expect(new Headers(options.headers).get(SESSION_DETAIL_EMBED_RECIPIENT_HEADER)).toBe('1');
      const id = url.pathname.split('/').at(-1)!;
      details.push(id);
      const read = reads.get(id);
      if (!read) throw new Error('Unexpected exact Session read');
      return read();
    }));
    const client = connect({ endpoint: 'https://happier.example', token });
    try {
      const page = await client.embed.listSessions();
      expect(page).toMatchObject({ nextCursor: 'next-page', hasNext: true });
      expect(page).not.toHaveProperty('attentionNextCursor');
      expect(page).not.toHaveProperty('attentionHasNext');
      expect(page.sessions[0]).toMatchObject({ id: 'readable', title: 'Lead call' });
      expect(page.sessions.slice(1)).toEqual([
        { id: 'locked' },
        { id: 'unknown-metadata' },
        { id: 'limited' },
      ]);
      expect(details.sort()).toEqual([...reads.keys()].sort());
    } finally { await client.close(); }
  });

  it('refuses starting Sessions from an unsigned Embed on an encrypted Account before any Action request', async () => {
    const paths: string[] = [];
    let create: unknown = grant.create;
    vi.stubGlobal('fetch', vi.fn(async (url: URL) => {
      paths.push(url.pathname);
      return json({ ...self, accountEncryptionMode: 'e2ee', grant: { ...grant, create } });
    }));
    const client = connect({ endpoint: 'https://happier.example', token: TOKEN });
    try {
      // Its owner signed nothing about this Embed.
      await expect(client.embed.createSession()).rejects.toMatchObject({ code: 'client_required', message: expect.stringContaining('Create a new Embed') });
      create = null;
      await expect(client.embed.createSession()).rejects.toMatchObject({ code: 'create_not_granted' });
      expect(new Set(paths)).toEqual(new Set(['/v1/auth/api-tokens/self']));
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

  it.each(['work', 'personal'])('uses the exact Custom ACP definition %s from the Embed grant', async (definitionId) => {
    const { agentTarget } = buildConfiguredAcpAgentSelectionV1(definitionId);
    vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
      if (url.pathname.endsWith('/self')) return json({ ...self, grant: {
        ...grant, create: { ...grant.create, agentTargetKey: buildBackendTargetKeyV2(agentTarget) },
      } });
      const actionId = url.pathname.split('/').at(-1);
      if (actionId === 'agents.backends.list') return new Response(JSON.stringify({ error: 'credential_scope_denied' }), { status: 403 });
      const body = JSON.parse(String(options.body));
      expect(body.input.agentTarget).toEqual(agentTarget);
      return json({ v: 1, actionId, requestId: body.requestId, execution: { ok: true, result: {
        type: 'success', disposition: 'created', sessionId: definitionId,
        executionTarget: { serverId: 'home', machineId: 'machine-1' },
        organizationPlacement: { sectionId: 'leads', tagIds: ['inbound', 'hot'] }, initialInput: { status: 'notRequested' },
      } } });
    }));
    const client = connect({ endpoint: 'https://happier.example', token: TOKEN });
    try {
      await expect(client.embed.createSession({})).resolves.toMatchObject({ id: definitionId });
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
      const input = { embedPublicKey: FRAME_PUBLIC_KEY, expiresInSeconds: 900 };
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
        embedPublicKey: FRAME_PUBLIC_KEY, expiresInSeconds: 900,
      }).then(
        () => 'issued',
        (error: unknown) => error instanceof Error && 'code' in error ? error.code : 'unexpected_error',
      );
      expect(outcome).toBe('session_key_not_transferable');
      expect(mint).not.toHaveBeenCalled();
    } finally { await client.close(); }

    // An Embed whose owner signed what it may do signs for its visitor. Only the visitor's page opens the secret.
    const wrappingSecret = new Uint8Array(32).fill(7);
    const frame = await createXWingDraft11Recipient(new Uint8Array(32).fill(23));
    const key = (fill: number) => new Uint8Array(32).fill(fill);
    const signing = connect({ endpoint: 'https://happier.example', token: formatAccountApiTokenCredentialV1({ bearer: TOKEN,
      wrappingSecret: encodeBase64(wrappingSecret, 'base64url'), serverIdentityId: 'srv_embed', accountId: self.accountId,
      contentPublicKey: encodeBase64(key(6), 'base64'), permissionPublicKey: encodeBase64(key(5), 'base64url') }) });
    try {
      const issued = await signing.embed.createCredential({ embedPublicKey: encodeBase64(frame.publicKey, 'base64url'), expiresInSeconds: 900 });
      const { proof, ...rest } = projectEmbedCredentialV1(issued);
      expect(rest).toEqual({ token: issued.token, expiresAt: issued.expiresAt });
      expect(proof!.permissionPublicKey).toBe(encodeBase64(key(5), 'base64url'));
      const secret = openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(proof!.secret, 'base64'), purpose: 'session', recipient: frame, kem: await loadXWingDraft11() })!;
      const minted = JSON.parse(String(mint.mock.calls[0]![0].body)) as { grant: unknown; expiresAt: string };
      const stated = verifyApiTokenChildStatementV1({ statement: proof!.statement, tokenId: issued.tokenId, parent: { homeId: 'srv_embed',
        accountId: self.accountId, tokenId: TOKEN_ID, proofPublicKey: encodeBase64(deriveApiTokenProofKeyPairV1(wrappingSecret).publicKey, 'base64url') } });
      expect(stated).toEqual({ v: 1, homeId: 'srv_embed', accountId: self.accountId, parentTokenId: TOKEN_ID, tokenId: issued.tokenId,
        proofPublicKey: encodeBase64(deriveApiTokenProofKeyPairV1(secret).publicKey, 'base64url'), grant: minted.grant, expiresAt: minted.expiresAt });
    } finally { frame.secretKey.fill(0); await signing.close(); }
  });

  it('mints a plain Home Session credential for an encrypted Account without bootstrapping its key', async () => {
    const childLabelRecipient = await createChildLabelRecipientFixture();
    const session = { ...plainSession, metadataLayoutVersion: 1, share: null, runtimePlacement: { kind: 'home' },
      ownerMetadata: { t: 'plain', v: { v: 1, runtime: { modelOverrideV1: { v: 1, updatedAt: 123, modelId: 'cloud-model' } } } } };
    vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
      if (url.pathname.endsWith('/self')) return json({ ...self, accountEncryptionMode: 'e2ee',
        ...(url.searchParams.get('recipient') === 'embed-child-label' ? { childLabelRecipient } : {}) });
      if (url.pathname.endsWith('/children/create')) return mintResponse(JSON.parse(String(options.body)) as Record<string, unknown>);
      if (url.pathname.endsWith('/children/revoke')) return json({ revoked: true });
      if (url.pathname === '/v2/sessions/session-1') return json({ session });
      throw new Error(`Unexpected request for a plain Home Session: ${url.pathname}`);
    }));
    const client = connect({ endpoint: 'https://happier.example', token: TOKEN });
    try {
      const issuance = client.embed.createCredential({ sessionId: session.id, expiresInSeconds: 900,
        embedPublicKey: FRAME_PUBLIC_KEY });
      await expect(issuance.then(
        () => 'issued',
        (error: unknown) => error instanceof Error && 'code' in error ? error.code : 'unexpected_error',
      )).resolves.toBe('issued');
      const issued = await issuance;
      expect(issued.sessionKey === undefined).toBe(true);
      expect('sessionOptions' in issued).toBe(false);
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
        embedPublicKey: FRAME_PUBLIC_KEY,
        expiresInSeconds: 900, requireCreatedBy: TOKEN_ID })).rejects.toMatchObject({
        code: 'api_token_child_invalid', status: 400 });
      // The embed flow forwards its already-read Account mode to child creation without a second /self read.
      expect(paths).toEqual(['/v1/auth/api-tokens/self', '/v1/auth/api-tokens/children/create']);
    } finally { await client.close(); }
  });

  it('gives a frame the key of a Session sealed to its Embed, and nothing else of the Account', async () => {
    const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
    const accountSeed = new Uint8Array(32).fill(19);
    const frame = await createXWingDraft11Recipient(new Uint8Array(32).fill(23));
    const dataKey = new Uint8Array(32).fill(29);
    const wrappingSecret = new Uint8Array(32).fill(7);
    const context = { serverIdentityId: 'srv_embed', accountId: self.accountId, tokenId: TOKEN_ID,
      contentPublicKey: encodeBase64(deriveBoxPublicKeyFromSeed(accountSeed), 'base64') };
    const permissionPublicKey = encodeBase64(new Uint8Array(32).fill(5), 'base64url');
    const token = formatAccountApiTokenCredentialV1({ bearer: TOKEN,
      serverIdentityId: context.serverIdentityId, accountId: context.accountId, contentPublicKey: context.contentPublicKey,
      wrappingSecret: encodeBase64(wrappingSecret, 'base64url'), permissionPublicKey });
    const { publicKey: recipientPublicKey } = await createApiTokenEmbedSessionRecipientV1(wrappingSecret);
    const encryptionAccess = { v: 3, serverIdentityId: context.serverIdentityId, contentPublicKey: context.contentPublicKey,
      embedSessionRecipientPublicKey: encodeBase64(recipientPublicKey, 'base64url') };
    const kem = await loadXWingDraft11();
    const sealToEmbed = (sessionId: string) => encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'other', purpose: 'session',
      dataKey, recipientPublicKey, randomBytes, kem, context: createSessionEmbedRecipientContextV1({ ...context, sessionId }) }), 'base64');
    const ownerLegacyKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey,
      recipientPublicKey: deriveBoxPublicKeyFromSeed(accountSeed), randomBytes }), 'base64');
    const ownerSelfKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'self', dataKey,
      contentRoot: deriveAccountContentRootV2(new Uint8Array(32).fill(37)), randomBytes }), 'base64');

    const sessionContent = createSessionContentEncryption(dataKey);
    const sharedMetadata = SessionSharedMetadataV1Schema.parse({ v: 1 });
    const metadata = await sessionContent.encryptRaw(sharedMetadata);
    const message = { role: 'user', content: 'stored before either frame credential' };
    const ciphertext = await sessionContent.encryptRaw(message);
    const delivered = { ...plainSession, share: null, encryptionMode: 'e2ee', metadata, metadataLayoutVersion: 1,
      ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), randomBytes,
        material: { type: 'dataKey', machineKey: deriveBoxSecretKeyFromSeed(accountSeed) },
        ownerMetadata: SessionOwnerMetadataV1Schema.parse({ v: 1, runtime: { permissionMode: 'read-only' } }) }),
      dataEncryptionKey: sealToEmbed(plainSession.id) };
    let session: Record<string, unknown> = delivered;

    const childLabelRecipient = await createChildLabelRecipientFixture();
    const activeChildren = new Set<string>();
    let bootstraps = 0;
    let revokeUnavailable = false;
    vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
      if (url.pathname.endsWith('/self')) return json({ ...self, accountEncryptionMode: 'e2ee',
        ...(url.searchParams.has('recipient') ? { childLabelRecipient } : {}) });
      if (url.pathname.endsWith('/children/create')) {
        const request = JSON.parse(String(options.body)) as Record<string, unknown>;
        expect(request.grant).toMatchObject({ targets: { sessions: [plainSession.id], machines: [] }, create: null });
        activeChildren.add(String(request.tokenId));
        return mintResponse(request);
      }
      if (url.pathname.endsWith('/children/revoke')) {
        if (revokeUnavailable) return json({ error: 'internal_error' }, 500);
        return json({ revoked: activeChildren.delete((JSON.parse(String(options.body)) as { tokenId: string }).tokenId) });
      }
      if (url.pathname.endsWith('/encryption-access')) {
        bootstraps++;
        return json({ v: 1, accountId: context.accountId, tokenId: TOKEN_ID, encryptionAccess });
      }
      if (url.pathname === '/v1/machines') return json([]);
      return json({ session });
    }));
    const client = connect({ endpoint: 'https://happier.example', token });
    const input = { sessionId: plainSession.id, expiresInSeconds: 900,
      embedPublicKey: encodeBase64(frame.publicKey, 'base64url') };
    try {
      const issuedTokenIds: string[] = [];
      for (let renewal = 0; renewal < 2; renewal++) {
        const issuance = client.embed.createCredential(input);
        await expect(issuance.then(
          () => 'issued',
          (error: unknown) => error instanceof Error && 'code' in error ? error.code : 'unexpected_error',
        )).resolves.toBe('issued');
        const issued = await issuance;
        expect(issuedTokenIds).not.toContain(issued.tokenId);
        issuedTokenIds.push(issued.tokenId);
        const bridge = projectEmbedCredentialV1(issued);
        expect(Object.keys(bridge).sort()).toEqual(['expiresAt', 'proof', 'sessionKey', 'token']);
        expect(bridge.proof?.permissionPublicKey).toBe(permissionPublicKey);
        const stated = verifyApiTokenChildStatementV1({
          statement: bridge.proof!.statement, tokenId: issued.tokenId,
          parent: { homeId: context.serverIdentityId, accountId: context.accountId, tokenId: TOKEN_ID,
            proofPublicKey: encodeBase64(deriveApiTokenProofKeyPairV1(wrappingSecret).publicKey, 'base64url') },
        });
        expect(stated?.grant).toMatchObject({
          targets: { sessions: [plainSession.id], machines: [] }, create: null, permissionModes: ['default'],
          actions: { ids: ['session.model.set'] },
        });
        const openedKey = openEncryptedDataKeyEnvelopeV1({ purpose: 'session', recipient: frame, kem,
          envelope: decodeBase64(EmbedSessionKeyV1Schema.parse(bridge.sessionKey), 'base64') });
        if (!openedKey) throw new Error('The frame could not open the bridge key');
        await expect(createSessionContentEncryption(openedKey).decryptRaw(ciphertext)).resolves.toEqual(message);
      }
      expect(bootstraps).toBe(1);

      session = plainSession;
      const plain = await client.embed.createCredential(input);
      expect(plain.sessionKey).toBeUndefined();
      issuedTokenIds.push(plain.tokenId);

      const otherKey = createSessionContentEncryption(new Uint8Array(32).fill(41));
      for (const [change, code] of [
        [{ dataEncryptionKey: ownerLegacyKey }, 'session_content_locked'],
        [{ dataEncryptionKey: ownerSelfKey }, 'session_content_locked'],
        [{ dataEncryptionKey: sealToEmbed('session-2') }, 'session_content_locked'],
        [{ metadata: await otherKey.encryptRaw(sharedMetadata) }, 'session_key_not_transferable'],
        [{ metadata: await sessionContent.encryptRaw({ v: 1, privateResource: 'not Session shared metadata' }) }, 'session_key_not_transferable'],
        [{ metadataLayoutVersion: 0, ownerMetadata: undefined, dataEncryptionKey: ownerLegacyKey }, 'session_key_not_transferable'],
      ] as const) {
        session = { ...delivered, ...change };
        await expect(client.embed.createCredential(input)).rejects.toMatchObject({ code });
        expect([...activeChildren]).toEqual(issuedTokenIds);
      }
      revokeUnavailable = true;
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({
        code: 'session_key_not_transferable', cause: expect.any(AggregateError) });

      // A call in the owner's name needs an Account key.
      await expect(client.sessions.list({}, { target: { kind: 'machine', machineId: 'machine-1' } }))
        .rejects.toMatchObject({ code: 'client_required' });
    } finally { frame.secretKey.fill(0); await client.close(); }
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
        embedPublicKey: FRAME_PUBLIC_KEY };
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({ code: 'session_key_not_transferable' });
      session = { ...plainSession, encryptionMode: 'e2ee', dataEncryptionKey: 'invalid-envelope' };
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({ code: 'session_key_not_transferable' });
      session = { ...plainSession, encryptionMode: 'e2ee', metadataLayoutVersion: 1,
        share: { accessLevel: 'view', canApprovePermissions: false }, dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
        purpose: 'session',
        suite: 'legacy',
        dataKey: new Uint8Array(32).fill(29), recipientPublicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(19)),
        randomBytes: (length) => new Uint8Array(length).fill(31),
      }), 'base64') };
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({ code: 'encryption_credential_required' });
      session = { ...plainSession, encryptionMode: undefined };
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({ code: 'invalid_session_snapshot' });
      accountEncryptionMode = 'plain';
      session = { ...plainSession, encryptionMode: 'e2ee' };
      await expect(client.embed.createCredential(input)).rejects.toMatchObject({ code: 'account_mode_mismatch' });
      expect(activeChildren.size).toBe(0);
    } finally { await client.close(); }
  });
});
