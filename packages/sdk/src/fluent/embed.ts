import type { ActionIdFamilyV1 } from '@happier-dev/protocol/actions/actionIds';
import type { ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { EmbedConfigV1, EmbedCredentialV1 } from '@happier-dev/protocol/embed';
import type { HappierApiTokens } from '../connect.js';
import type { EmbedSessionRecipient, SignChildToken } from '../clientCredential.js';
import { HappierTransportError } from '../errors.js';
import type { ActionExecutionOptions } from '../types.js';
import type { SessionSummary } from '@happier-dev/protocol/sessions/control/listResult';
import type { SessionListQueryV1 } from '@happier-dev/protocol/sessions/listing/query';
import type { HappierMachineSessions, HappierSessionListInput, HappierSessions } from './sessions.js';
import type { PublicActionResultById } from '../actions/generated.js';

/** Routing and creation bounds come only from the parent API-token grant. */
export type HappierEmbedActionOptions = Readonly<Omit<ActionExecutionOptions, 'target'>>;
export type HappierEmbedOptions = Readonly<{ signal?: AbortSignal }>;
export type HappierEmbedCreateSessionInput = Readonly<{
  model?: NonNullable<ApiTokenGrantV1['models']>[number];
  title?: string;
  initialMessage?: string;
  permissionMode?: string;
}>;
export type HappierEmbedListSessionsInput = Readonly<
  Omit<HappierSessionListInput, 'folderIds' | 'tagIds'> & { folderId?: string | null; tagIds?: readonly string[] }
>;
export type HappierEmbedCreateCredentialInput = Readonly<{
  sessionId?: string;
  embedPublicKey: string;
  expiresInSeconds: number;
  requireCreatedBy?: string;
}>;
export type HappierEmbedCredential = Readonly<EmbedCredentialV1 & { tokenId: string }>;
type EmbedEncryptedSessionList = Readonly<{
  sessions: Array<SessionSummary | Readonly<{ id: string; title?: never }>>;
  nextCursor: string | null;
  hasNext: boolean;
  attentionNextCursor?: never;
  attentionHasNext?: never;
}>;
export type HappierEmbed = Readonly<{
  get: (options?: HappierEmbedOptions) => Promise<EmbedConfigV1>;
  createSession: (input?: HappierEmbedCreateSessionInput, options?: HappierEmbedActionOptions) => ReturnType<HappierMachineSessions['spawn']>;
  listSessions: (input?: HappierEmbedListSessionsInput, options?: ActionExecutionOptions) => Promise<PublicActionResultById['session.list'] | EmbedEncryptedSessionList>;
  createCredential: (input: HappierEmbedCreateCredentialInput, options?: HappierEmbedOptions) => Promise<HappierEmbedCredential>;
}>;

type EmbedParams = Readonly<{
  apiTokens: Pick<HappierApiTokens, 'self' | 'revokeChild'>;
  createChildToken: (
    input: Parameters<HappierApiTokens['createChild']>[0],
    options?: Readonly<{ signal?: AbortSignal; accountEncryptionMode?: Awaited<ReturnType<HappierApiTokens['self']>>['accountEncryptionMode'] }>,
  ) => ReturnType<HappierApiTokens['createChild']>;
  machineSessions: (machineId: string) => HappierMachineSessions;
  sessions: HappierSessions;
  readSessionPage: (query: SessionListQueryV1, options?: ActionExecutionOptions) => Promise<unknown>;
  readSession: (sessionId: string, signal?: AbortSignal, embedRecipient?: boolean) => Promise<unknown>;
  requireSessionId: (sessionId: string) => string;
  getEmbedSessionRecipient?: (signal?: AbortSignal) => Promise<EmbedSessionRecipient | null>;
  /** Present when the owner signed what this Embed may do. An Embed made before that can't start chats on an encrypted Account. */
  signChildToken?: SignChildToken;
}>;

const NEW_EMBED_REQUIRED = 'This Embed can’t start chats on an encrypted Account. Create a new Embed to start chats here.';

function refuse(code: string): never {
  throw new HappierTransportError(`The embed operation was refused: ${code}.`, { code });
}

/** Preserve the parent's vocabulary, expanding only families that contain removed authority. */
async function sessionChildGrant(parent: ApiTokenGrantV1, sessionId: string): Promise<ApiTokenGrantV1> {
  const { ACTION_ID_FAMILIES_V1 } = await import('@happier-dev/protocol/actions/actionIds');
  const removed = new Set<string>(['session.spawn_new', ...ACTION_ID_FAMILIES_V1.session_targeting]);
  const families: ActionIdFamilyV1[] = [];
  const ids = new Set(parent.actions?.ids.filter((id) => !removed.has(id)) ?? []);
  const parentFamilies = parent.actions?.families ?? Object.keys(ACTION_ID_FAMILIES_V1) as ActionIdFamilyV1[];
  for (const family of parentFamilies) {
    if (family === 'session_targeting') continue;
    const members: readonly string[] = ACTION_ID_FAMILIES_V1[family];
    if (members.some((id) => removed.has(id))) {
      for (const id of members) if (!removed.has(id)) ids.add(id);
    } else families.push(family);
  }
  return { ...parent, actions: { families, ids: [...ids] },
    targets: { sessions: [sessionId], machines: [] }, create: null };
}

export function createEmbed(params: EmbedParams): HappierEmbed {
  const readParent = async (options?: HappierEmbedOptions) => {
    const parent = await params.apiTokens.self(options);
    if (parent.embedConfig === null) refuse('not_an_embed_key');
    return { grant: parent.grant, config: parent.embedConfig, accountMode: parent.accountEncryptionMode };
  };
  const embed: HappierEmbed = {
    async get(options) { return (await readParent(options)).config; },
    async createSession(input = {}, options) {
      const { grant, accountMode } = await readParent(options);
      if (grant.create === null) refuse('create_not_granted');
      if (accountMode === 'e2ee' && !params.signChildToken) throw new HappierTransportError(NEW_EMBED_REQUIRED, { code: 'client_required' });
      const [
        { isApiTokenGrantCreationMachineCoveredV1, isModelRefGrantedV1, resolveEffectiveApiTokenModelRefV1, resolveEffectiveApiTokenPermissionModeV1 },
        permissionModes,
      ] = await Promise.all([
        import('@happier-dev/protocol/auth/apiTokenGrant'),
        input.permissionMode === undefined
          ? Promise.resolve(null)
          : import('@happier-dev/protocol/sessions/metadata/permission-modes'),
      ]);
      if (!isApiTokenGrantCreationMachineCoveredV1(grant)) refuse('create_not_granted');
      const requested = input.permissionMode === undefined ? null : permissionModes!.parseSessionPermissionModeAlias(input.permissionMode);
      const permissionMode = resolveEffectiveApiTokenPermissionModeV1(grant, requested ?? undefined);
      if (permissionMode === null) refuse('permission_mode_not_granted');
      if (input.model !== undefined && (!isModelRefGrantedV1(grant, input.model)
        || input.model.agentTargetKey !== grant.create.agentTargetKey)) refuse('model_not_granted');
      const model = resolveEffectiveApiTokenModelRefV1(grant, input.model, grant.create.agentTargetKey);
      if (model === null) refuse('model_not_granted');
      return params.machineSessions(grant.create.machineId).spawn({
        agent: grant.create.agentTargetKey,
        directory: { kind: 'managed' }, organizationPlacement: {
          sectionId: grant.create.placement.folderId, tagIds: grant.create.placement.tagIds,
        },
        permissionMode,
        ...(grant.create.connectedServices === undefined ? {} : { connectedServices: grant.create.connectedServices }),
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.initialMessage === undefined ? {} : { initialMessage: input.initialMessage }),
        // Initial selection has no prior mutation to order; keep retry payloads identical.
        ...(model === 'automatic' ? {} : { modelSelection: { v: 1, ref: model, updatedAt: 0 } }),
      }, { signal: options?.signal, requestId: options?.requestId });
    },
    async listSessions(input = {}, options) {
      const { config, accountMode } = await readParent(options);
      const folderId = input.folderId === undefined ? config.organization.folderId : input.folderId;
      const tagIds = input.tagIds === undefined ? config.organization.tagIds : [...input.tagIds];
      if (!folderId && tagIds.length === 0) refuse('listing_filter_required');
      const { folderId: _folderId, tagIds: _tagIds, ...query } = input;
      const selection = { ...query, folderIds: folderId ? [folderId] : [], tagIds };
      if (accountMode !== 'e2ee') return params.sessions.list(selection, options);

      const [{ SessionEmbedFilteredListResponseV1Schema }, { buildFluentSessionListQuery }] = await Promise.all([
        import('@happier-dev/protocol/sessions/listing/response'),
        import('./sessions.js'),
      ]);
      const page = SessionEmbedFilteredListResponseV1Schema.safeParse(
        await params.readSessionPage(buildFluentSessionListQuery(selection), options),
      );
      if (!page.success) refuse('invalid_session_snapshot');
      const { sessionIds, ...continuation } = page.data;
      if (sessionIds.length === 0) return { ...continuation, sessions: [] };

      const signal = options?.signal;
      const [
        { V2SessionByIdResponseSchema },
        { readSessionKeyBoundSharedMetadataV1 },
        { openEmbedSessionDataKey, createSessionContentEncryption },
        { projectSessionSummaryV1 },
        { SESSION_EMBED_KEY_PENDING_ERROR },
        recipient,
      ] = await Promise.all([
        import('@happier-dev/protocol/sessions/control/contract'),
        import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1'),
        import('../live/openSessionDataKey.js'),
        import('@happier-dev/protocol/sessions/control/listResult'),
        import('@happier-dev/protocol/auth/accountApiTokens'),
        params.getEmbedSessionRecipient?.(signal),
      ]);
      if (recipient === undefined) refuse('encryption_credential_required');
      if (recipient === null) refuse('not_an_embed_key');
      const sessions = await Promise.all(sessionIds.map(async sessionId => {
        let rawSession: unknown;
        try {
          rawSession = await params.readSession(sessionId, signal, true);
        } catch (error) {
          signal?.throwIfAborted();
          if (!(error instanceof HappierTransportError)) throw error;
          // The exact read can see an access or envelope withdrawal after Home made the page.
          if (error.status === 404 || error.code === 'credential_scope_denied'
              || error.code === SESSION_EMBED_KEY_PENDING_ERROR) return null;
          if (error.status === 429) return { id: sessionId };
          throw error;
        }
        const parsed = V2SessionByIdResponseSchema.safeParse(rawSession);
        if (!parsed.success || parsed.data.session.id !== sessionId || parsed.data.session.encryptionMode !== 'e2ee') {
          refuse('invalid_session_snapshot');
        }
        const { id, createdAt, updatedAt, active, activeAt, encryptionMode, dataEncryptionKey, metadata, metadataLayoutVersion } = parsed.data.session;
        let key: Uint8Array | undefined;
        try {
          key = await openEmbedSessionDataKey(dataEncryptionKey, { ...recipient, sessionId }, signal);
          const decryptedMetadata = await createSessionContentEncryption(key).decryptRaw(metadata);
          signal?.throwIfAborted();
          const shared = readSessionKeyBoundSharedMetadataV1({ metadataLayoutVersion, decryptedMetadata });
          if (!shared) return { id };
          return projectSessionSummaryV1({
            row: { id, createdAt, updatedAt, active, activeAt, encryptionMode },
            metadata: { summary: shared.summary },
            encryption: { type: 'dataKey' },
          });
        } catch (error) {
          signal?.throwIfAborted();
          if (error instanceof HappierTransportError && error.code === 'session_content_locked') return { id };
          throw error;
        } finally {
          key?.fill(0);
        }
      }));
      signal?.throwIfAborted();
      return { ...continuation, sessions: sessions.filter(session => session !== null) };
    },
    async createCredential(input, options) {
      const [
        { decodeBase64, encodeBase64 },
        { EmbedCredentialV1Schema, EmbedPublicKeyV1Schema },
        { readEncryptedDataKeyEnvelopeV1Base64Tag },
      ] = await Promise.all([
        import('@happier-dev/protocol/crypto/base64'),
        import('@happier-dev/protocol/embed/embedBridgeV1'),
        import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1'),
      ]);
      const publicKey = decodeBase64(EmbedPublicKeyV1Schema.parse(input.embedPublicKey), 'base64url');
      if (!Number.isFinite(input.expiresInSeconds) || input.expiresInSeconds <= 0) {
        throw new TypeError('expiresInSeconds must be finite and positive');
      }
      const expiresAt = new Date(Date.now() + input.expiresInSeconds * 1_000).toISOString();
      const { grant, config, accountMode } = await readParent(options);
      const sessionId = input.sessionId === undefined ? undefined : params.requireSessionId(input.sessionId);
      let childGrant: ApiTokenGrantV1;
      if (sessionId === undefined) {
        const { isApiTokenGrantCreationMachineCoveredV1 } = await import('@happier-dev/protocol/auth/apiTokenGrant');
        if (grant.create === null || !isApiTokenGrantCreationMachineCoveredV1(grant)) refuse('create_not_granted');
        if (!config.newChat?.enabled) refuse('new_chat_disabled');
        if (input.requireCreatedBy !== undefined) throw new TypeError('requireCreatedBy requires sessionId');
        if (accountMode === 'e2ee' && !params.signChildToken) {
          throw new HappierTransportError(NEW_EMBED_REQUIRED, { code: 'session_key_not_transferable' });
        }
        childGrant = { ...grant, actions: { families: [], ids: ['session.spawn_new'] }, approve: false,
          targets: { sessions: [], machines: [grant.create.machineId] } };
      } else childGrant = await sessionChildGrant(grant, sessionId);
      // Attribution is checked atomically by the mint owner, before any content read.
      const childInput = {
        label: sessionId === undefined ? 'Embed new chat' : 'Embed session',
        expiresAt,
        grant: childGrant,
        ...(input.requireCreatedBy === undefined ? {} : { requireCreatedByChildTokenId: input.requireCreatedBy }),
      };
      const minted = await params.createChildToken(childInput, {
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
        accountEncryptionMode: accountMode,
      });
      const ephemeralSecrets: Uint8Array[] = [];
      const randomBytes = (length: number) => {
        const bytes = globalThis.crypto.getRandomValues(new Uint8Array(length));
        ephemeralSecrets.push(bytes);
        return bytes;
      };
      try {
      if (minted.apiToken.expiresAt === null) refuse('invalid_api_token_output');
      const credential = { token: minted.token, expiresAt: minted.apiToken.expiresAt, tokenId: minted.apiToken.tokenId };
      const sealToFrame = async (dataKey: Uint8Array) => {
        const [{ sealXWingBoxV1 }, { loadXWingDraft11 }] = await Promise.all([
          import('@happier-dev/protocol/crypto/xWingBoxV1'),
          import('@happier-dev/protocol/crypto/xWingDraft11'),
        ]);
        return encodeBase64(sealXWingBoxV1({
          purpose: 'session', plaintext: dataKey, recipientPublicKey: publicKey,
          context: new Uint8Array(), kem: await loadXWingDraft11(), randomBytes,
        }), 'base64');
      };
      const makeProof = async () => {
        if (!params.signChildToken) return undefined;
        const { secret, statement, permissionPublicKey } = await params.signChildToken({ tokenId: credential.tokenId, grant: childGrant,
          expiresAt: credential.expiresAt, receivesSessionKeys: false });
        ephemeralSecrets.push(secret);
        return { secret: await sealToFrame(secret), statement, permissionPublicKey };
      };
      if (sessionId === undefined) {
        if (accountMode === 'plain') return credential;
        // The frame proves its start with this. The Embed itself receives the key of the Session it starts.
        return { ...EmbedCredentialV1Schema.parse({ token: credential.token, expiresAt: credential.expiresAt,
          proof: await makeProof() }), tokenId: credential.tokenId };
      }
      const [{ V2SessionByIdResponseSchema }, rawSession] = await Promise.all([
        import('@happier-dev/protocol/sessions/control/contract'),
        params.readSession(sessionId, options?.signal, accountMode === 'e2ee'),
      ]);
      const parsed = V2SessionByIdResponseSchema.safeParse(rawSession);
      if (!parsed.success || parsed.data.session.id !== sessionId) refuse('invalid_session_snapshot');
      const session = parsed.data.session;
      if (session.encryptionMode !== 'plain' && session.encryptionMode !== 'e2ee') refuse('invalid_session_snapshot');
      if (accountMode === 'plain') {
        if (session.encryptionMode !== 'plain' || session.dataEncryptionKey !== null || session.ownerMetadata?.t === 'encrypted') refuse('account_mode_mismatch');
        return credential;
      }
      // Session mode owns transcript encryption; Account mode independently owns owner metadata.
      const keyFormat = session.encryptionMode === 'e2ee' && session.dataEncryptionKey !== null
        ? readEncryptedDataKeyEnvelopeV1Base64Tag(session.dataEncryptionKey) : null;
      if (session.encryptionMode === 'e2ee' && (session.metadataLayoutVersion !== 1 || keyFormat === null)) {
        refuse('session_key_not_transferable');
      }
      if (session.encryptionMode === 'plain' && session.dataEncryptionKey !== null) refuse('account_mode_mismatch');
      const [{ isApiTokenGrantActionAllowedV1 }, { SESSION_MODEL_SET_ACTION_ID_V1, SESSION_PERMISSION_MODE_SET_ACTION_ID_V1 }] = await Promise.all([
        import('@happier-dev/protocol/auth/apiTokenGrant'),
        import('@happier-dev/protocol/actions/actionIds'),
      ]);
      const proof = isApiTokenGrantActionAllowedV1(childGrant, SESSION_MODEL_SET_ACTION_ID_V1)
        || isApiTokenGrantActionAllowedV1(childGrant, SESSION_PERMISSION_MODE_SET_ACTION_ID_V1)
        ? await makeProof() : undefined;
      // A plain Session on an encrypted Account has no transcript key to pass to the frame.
      if (session.encryptionMode === 'plain') {
        return proof ? { ...credential, proof } : credential;
      }
      const recipient = await params.getEmbedSessionRecipient?.(options?.signal);
      if (recipient === undefined) refuse('encryption_credential_required');
      if (recipient === null) refuse('not_an_embed_key');
      const [
        { openEmbedSessionDataKey, createSessionContentEncryption },
        { readSessionKeyBoundSharedMetadataV1 },
      ] = await Promise.all([
        import('../live/openSessionDataKey.js'),
        import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1'),
      ]);
      let dataKey: Uint8Array | undefined;
      try {
        dataKey = await openEmbedSessionDataKey(session.dataEncryptionKey, { ...recipient, sessionId }, options?.signal);
        const decryptedMetadata = await createSessionContentEncryption(dataKey).decryptRaw(session.metadata);
        options?.signal?.throwIfAborted();
        if (!readSessionKeyBoundSharedMetadataV1({ metadataLayoutVersion: session.metadataLayoutVersion, decryptedMetadata })) {
          refuse('session_key_not_transferable');
        }
        const sessionKey = await sealToFrame(dataKey);
        return { ...EmbedCredentialV1Schema.parse({ token: credential.token, expiresAt: credential.expiresAt,
          sessionKey, ...(proof ? { proof } : {}) }),
          tokenId: credential.tokenId };
      } finally {
        dataKey?.fill(0);
      }
      } catch (error) {
        // A refused handoff must not leave an unreturned child active. Cleanup is
        // independent of the caller's signal, which may already be aborted.
        try {
          await params.apiTokens.revokeChild(minted.apiToken.tokenId);
        } catch (cleanupError) {
          const cause = new AggregateError([error, cleanupError], 'Embed credential admission failed and its child could not be revoked.');
          if (!(error instanceof HappierTransportError)) throw cause;
          throw new HappierTransportError(error.message, {
            code: error.code,
            status: error.status,
            failureCause: error.failureCause,
            details: error.details,
            requestId: error.requestId,
            cause,
          });
        }
        throw error;
      } finally {
        for (const secret of ephemeralSecrets) secret.fill(0);
      }
    },
  };
  return Object.freeze(embed);
}
