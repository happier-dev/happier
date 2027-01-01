import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { requireExternalActionHeaders } from '@/api/externalActionHeaderRefusal';
import { isWidgetSessionBoardRootActionIdV1 } from '@happier-dev/protocol/widgets/instanceIdsV1';
import axios from '@/api/client/credentialAxios';
import { applySessionBoardItemPlacementV1, applySessionBoardLayoutOperationV1, resolveSessionBoardItemPlacementDestinationV1, removeSessionBoardItemPlacementsV1 } from '@happier-dev/protocol/sessions/board/layoutOperations';
import { isSessionSurfaceItemSourceCompatible, SessionSurfaceItemV1Schema, SessionSurfaceItemV1StoredSchema, type SessionSurfaceItemV1 } from '@happier-dev/protocol/sessions/board/item';
import { withSessionSurfaceItemPersonV1 } from '@happier-dev/protocol/sessions/board/itemFromAnotherPersonV1';
import { bindSessionBoardMutationRequestV1, classifySessionBoardMutationTransportResultV1, createSessionBoardFailureV1, createSessionBoardOutcomeUnknownFailureV1, projectSessionBoardActionFailureV1, projectSessionBoardAdapterFailureV1, SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1, SessionBoardGetInputV1Schema, SessionBoardItemRemoveInputV1Schema, SessionBoardLayoutUpdateInputV1Schema, SessionBoardItemUpsertInputV1Schema, SessionBoardMutationActionResultV1Schema, SessionBoardActionFailureV1Schema, projectSessionBoardGetResultV1, readSessionBoardRequestedItemsV1, sessionBoardActionUsesLayoutV1 } from '@happier-dev/protocol/sessions/board/actions';
import { projectSessionBoardFeatureDecisionFailureV1 } from '@happier-dev/protocol/sessions/board/errors';
import { countSessionBoardPlacedItemsV1, SessionBoardLayoutV1Schema } from '@happier-dev/protocol/sessions/board/layout';
import { SessionBoardMutationV1Schema } from '@happier-dev/protocol/sessions/board/mutations';
import type { SessionBoardItemPlacementParticipantV1, SessionBoardLayoutV1, SessionBoardReadProjectionEntryV1, SessionBoardActionIdV1 } from '@happier-dev/protocol/sessions/board';
import { SessionSystemRecordListQuerySchema } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';
import { classifyHomeDomainHttpMutationFailureV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { readArtifactWorkspaceFile, type ArtifactWorkspaceCaller } from '@/session/actions/publishArtifactFromWorkspaceFile';
import type { StoredCredentials } from '@/persistence';
import { configuration } from '@/configuration';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { withCliReadRecoveryHistory } from '@/api/client/accountKvJsonTransport';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { resolveCliFeatureDecision, resolveCliFeatureDecisionForServer } from '@/features/featureDecisionService';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { readSessionSystemRecordV1, listSessionSystemRecordsV1 } from '@/session/transport/http/sessionSystemRecordsHttp';
import { openSessionSystemRecord, sealSessionSystemRecordContent, validateSessionSystemRecordOpenedContent } from '@/session/systemRecords/sessionSystemRecordCodec';
import {
  resolveExactSessionOrCredentialCryptoContext,
  type SessionTransportEncryptionMaterial,
} from '@/session/transport/encryption/sessionEncryptionContext';
import { resolveExternalActionServerRequestHeaders, type ExternalActionHomeBinding } from '@/api/externalActionExecutionAuthorization';
import { AUTHORITY_CEILING_HEADER_V1, shouldSendBoardWriteAutomationCeiling } from '@happier-dev/protocol/actions/invocationAuthority';
import { areServerProfileIdentifiersEquivalent } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';

/** This carrier's issuance witness only: whether axios itself coded the failure. */
function readAxiosFailureCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const code = (error as Readonly<{ code?: unknown }>).code;
  return typeof code === 'string' ? code.trim().toUpperCase() : null;
}

function didAxiosRequestEnterTransport(error: unknown): boolean {
  return axios.isAxiosError(error) && error.request !== undefined && error.request !== null;
}

type SessionBoardActionFixedHome =
  | Readonly<{ serverId?: undefined; serverHttpBaseUrl?: undefined }>
  | Readonly<{ serverId: string; serverHttpBaseUrl: string }>;

export function createSessionBoardActionDeps(options: Readonly<{
  credentials: StoredCredentials;
  /** Exact Home snapshot already owned by the caller's runtime/connection; never fetched here. */
  resolveServerFeaturesSnapshot?: () =>
    | CliServerFeaturesSnapshot
    | undefined
    | Promise<CliServerFeaturesSnapshot | undefined>;
  /**
   * Stored-content material this composition already holds for one exact Session.
   *
   * A Runner runs under a Session-scoped runtime principal, so its credentials
   * carry no Account encryption material and the Session key it was bootstrapped
   * with is the only thing that can open its own Board. The provider is asked
   * per Session id and answers `null` for any other Session, so possession never
   * widens beyond the one Session; when it answers, that material decides, and
   * material that does not match the Session's mode still fails closed.
   */
  resolveExactSessionEncryptionMaterial?: (sessionId: string) => SessionTransportEncryptionMaterial | null;
  /** Reuses the Artifact publication caller's proven local Session workspace authority. */
  resolvePublishCaller?: (context: ActionExecutorContext, sessionId: string) => Promise<ArtifactWorkspaceCaller | null>;
}> & ExternalActionHomeBinding & SessionBoardActionFixedHome): Pick<ActionExecutorDeps, 'sessionBoardAction' | 'sessionBoardPrepareItem'> {
  if (
    (options.serverId === undefined) !== (options.serverHttpBaseUrl === undefined)
    || (options.serverId !== undefined && options.serverId.trim().length === 0)
    || (options.serverHttpBaseUrl !== undefined && options.serverHttpBaseUrl.trim().length === 0)
  ) {
    throw new Error('fixed_action_server_target_incomplete');
  }
  const profileId = options.serverId ?? configuration.activeServerId;
  const isSameHome = (identifier: string) => areServerProfileIdentifiersEquivalent(options.serverIdentityId ?? profileId, identifier, id =>
    id === profileId || id === options.serverIdentityId ? options.serverIdentityId : undefined);
  const serverUrl = options.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const sessionBoardPrepareItem: NonNullable<ActionExecutorDeps['sessionBoardPrepareItem']> = async ({ input, context, signal }) => {
    if (context.serverId && !isSameHome(context.serverId)) return createSessionBoardFailureV1('server_target_mismatch');
    if (signal?.aborted) return createSessionBoardFailureV1('cancelled');
    const parsed = SessionBoardItemUpsertInputV1Schema.safeParse(input);
    if (!parsed.success) return createSessionBoardFailureV1('session_board_invalid');
    const args = parsed.data;
    if (!('item' in args)) return createSessionBoardFailureV1('session_board_invalid');
    if (args.item.source.kind !== 'hostedHtml' || !('publicationSource' in args.item.source)) return args;
    try {
      const sessionId = args.sessionId ?? context.defaultSessionId;
      const caller = sessionId ? await options.resolvePublishCaller?.(context, sessionId) : null;
      if (!caller || caller.sessionId !== sessionId) return createSessionBoardFailureV1('unsupported_action');
      const acquired = await readArtifactWorkspaceFile({ caller, ...args.item.source.publicationSource, signal });
      if (!acquired.bundle) return createSessionBoardFailureV1('session_board_invalid');
      return SessionBoardItemUpsertInputV1Schema.parse({ ...args, item: { ...args.item, source: {
        kind: 'hostedHtml', source: acquired.bundle,
        ...(args.item.source.requestedCapabilities ? { requestedCapabilities: args.item.source.requestedCapabilities } : {}),
      } } });
    } catch (error) {
      const failure = readActionFailureEnvelope(error);
      if (failure?.errorCode === 'filesystem_identity_custody_unavailable' && !signal?.aborted) {
        return SessionBoardActionFailureV1Schema.parse({
          ok: false, errorCode: failure.errorCode, error: failure.errorCode, details: failure.details,
        });
      }
      return projectSessionBoardAdapterFailureV1(error, signal?.aborted ? 'cancelled' : 'session_board_invalid');
    }
  };
  async function put(
    actionId: SessionBoardActionIdV1,
    sessionId: string,
    input: unknown,
    intent: unknown,
    context: Parameters<NonNullable<ActionExecutorDeps['sessionBoardAction']>>[0]['context'],
    signal?: AbortSignal,
  ) {
    const serverId = context.serverId ?? profileId;
    if (actionId === 'session.board.get') return createSessionBoardFailureV1('unsupported_action');
    const declared = bindSessionBoardMutationRequestV1({ sessionId, mutation: SessionBoardMutationV1Schema.parse(input) });
    const mutation = declared.body;
    const path = declared.path;
    const binding = context.externalActionExecutionAuthorization?.binding;
    const effectActionId = actionId === 'session.board.item.upsert'
      && binding && 'grant' in binding && isWidgetSessionBoardRootActionIdV1(binding.actionId)
      ? binding.actionId : actionId;
    const authorization = resolveExternalActionServerRequestHeaders({ context, effectActionId,
      method: declared.method, path, body: mutation, daemonToken: options.credentials.token, serverIdentityId: options.serverIdentityId,
      ...(options.externalActionMachineRequestPrivateKey ? { privateKey: options.externalActionMachineRequestPrivateKey } : {}),
      ...(options.externalActionMachineInstallationId ? { installationId: options.externalActionMachineInstallationId } : {}),
    });
    if (!authorization.ok) return createSessionBoardFailureV1('not_authenticated');
    if (signal?.aborted) return createSessionBoardFailureV1('cancelled');
    let response;
    try { response = await axios.request<unknown>({ url: `${serverUrl}${path}`, method: declared.method,
      data: mutation, headers: {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        ...authorization.headers,
        'Content-Type': 'application/json',
        ...(shouldSendBoardWriteAutomationCeiling(context) ? { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' } : {}),
      },
      timeout: configuration.sessionControlHttpTimeoutMs, validateStatus: () => true, signal,
    }); } catch (error) {
      // This carrier owns only its axios witness; whether an issued mutation may have committed
      // is the Protocol seam owner's single decision, shared with the browser carrier, so one
      // sealed mutation cannot mean "offline" here and "outcome unknown" there.
      const code = readAxiosFailureCode(error);
      const issued = didAxiosRequestEnterTransport(error) || (code !== null && code !== 'ERR_CANCELED');
      const disposition = classifyHomeDomainHttpMutationFailureV1({ error, issued, aborted: signal?.aborted === true });
      if (disposition !== 'outcome_unknown') {
        return projectSessionBoardAdapterFailureV1(error, disposition === 'cancelled' ? 'cancelled' : 'offline');
      }
      return createSessionBoardOutcomeUnknownFailureV1({
        actionId, serverId, sessionId, requestBody: JSON.stringify(mutation), mutationRequest: mutation, intent,
      });
    }
    const settlement = classifySessionBoardMutationTransportResultV1({
      actionId,
      serverId,
      sessionId,
      intent,
      // Recovery evidence records only the logical Board mutation.
      get requestBody() { return JSON.stringify(mutation); },
      mutationRequest: mutation,
      status: response.status,
      body: response.data,
    });
    return settlement.kind === 'applied'
      ? { ok: true as const, result: settlement.result }
      : settlement.result;
  }
  const sessionBoardAction: NonNullable<ActionExecutorDeps['sessionBoardAction']> = async ({ actionId, input, context, signal, includeWidgetItems }) => {
    if (context.serverId && !isSameHome(context.serverId)) return createSessionBoardFailureV1('server_target_mismatch');
    // Echo the admitted address expected by this caller's strict result reader.
    // The generic widget port uses the portable Home; Session MCP may use its profile.
    const serverId = context.serverId ?? profileId;
    if (signal?.aborted) return createSessionBoardFailureV1('cancelled');
    const parsed = SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1[actionId].safeParse(input);
    if (!parsed.success) return createSessionBoardFailureV1('session_board_invalid');
    const common = parsed.data;
    const sessionId = common.sessionId ?? context.defaultSessionId;
    if (!sessionId) return createSessionBoardFailureV1('session_board_invalid');
    const binding = context.externalActionExecutionAuthorization?.binding;
    // Widget Actions retain Account placement. Their Board phase signs the
    // Session already selected by the admitted input.
    const boardContext: ActionExecutorContext = binding && 'grant' in binding && context.externalActionTarget?.kind === 'machine'
      && isWidgetSessionBoardRootActionIdV1(binding.actionId)
      ? { ...context, externalActionTarget: { kind: 'session', sessionId } } : context;
    const resolveAuthorizationHeaders = (request: Readonly<{ method: 'GET'; path: string }>) => {
      const effectActionId = binding?.actionId ?? actionId;
      const authorization = resolveExternalActionServerRequestHeaders({ context: boardContext, effectActionId,
        method: request.method, path: request.path, daemonToken: options.credentials.token, serverIdentityId: options.serverIdentityId,
        ...(options.externalActionMachineRequestPrivateKey ? { privateKey: options.externalActionMachineRequestPrivateKey } : {}),
        ...(options.externalActionMachineInstallationId ? { installationId: options.externalActionMachineInstallationId } : {}),
      });
      return requireExternalActionHeaders(authorization);
    };
    // Exact-Home decision first: only a positive sessions.board decision from the caller's
    // already-owned Home snapshot may widen detail to accessProjectionVersion=1 via the
    // canonical fetchSessionById owner. Missing/malformed/unsupported snapshots retain the
    // released bare owner/direct request; this host never probes here when a resolver exists.
    let decision: Awaited<ReturnType<typeof resolveCliFeatureDecisionForServer>>['decision'];
    let serverSnapshot: CliServerFeaturesSnapshot | undefined;
    if (typeof options.resolveServerFeaturesSnapshot === 'function') {
      try {
        serverSnapshot = await options.resolveServerFeaturesSnapshot();
      } catch {
        serverSnapshot = undefined;
      }
      decision = resolveCliFeatureDecision({
        featureId: 'sessions.board',
        ...(serverSnapshot ? { serverSnapshot } : {}),
      });
    } else {
      const resolved = await resolveCliFeatureDecisionForServer({
        featureId: 'sessions.board',
        serverUrl,
        ...(context.externalActionCredential ? { resolveAuthorizationHeaders } : {}),
      });
      decision = resolved.decision;
      serverSnapshot = resolved.serverSnapshot;
    }
    const needsBoard = sessionBoardActionUsesLayoutV1(actionId, common);
    if (needsBoard && decision.state !== 'enabled') return projectSessionBoardFeatureDecisionFailureV1(actionId, decision);
    const rawSession = await fetchSessionById({
      reason: 'session-action',
      token: options.credentials.token,
      serverUrl,
      sessionId,
      ...(serverSnapshot ? { serverFeaturesSnapshot: serverSnapshot } : {}),
      resolveAuthorizationHeaders,
      signal,
    });
    if (!rawSession || rawSession.id !== sessionId) return createSessionBoardFailureV1('session_board_forbidden');
    const capabilities = rawSession.effectiveAccess?.capabilities;
    if (!capabilities?.readTranscript || (actionId !== 'session.board.get' && !capabilities.editSessionRecords)) return createSessionBoardFailureV1('session_board_forbidden');
    const transport = { token: options.credentials.token, serverUrl, sessionId, signal, resolveAuthorizationHeaders };
    const cryptoOptions = {
      credentials: options.credentials,
      ...(options.resolveExactSessionEncryptionMaterial
        ? { resolveExactSessionEncryptionMaterial: options.resolveExactSessionEncryptionMaterial }
        : {}),
    };
    const ownsSession = rawSession.effectiveAccess?.level === 'owner';
    const crypto = actionId === 'session.board.get' && ownsSession && !boardContext.externalActionExecutionAuthorization
      ? await withCliReadRecoveryHistory({ credentials: options.credentials, serverBaseUrl: serverUrl, signal,
        usage: 'fresh-authority', allowUnavailableHistory: true,
        resolveAuthorizationHeaders: () => resolveAuthorizationHeaders({ method: 'GET', path: ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 }),
      }, history => resolveExactSessionOrCredentialCryptoContext({ ...cryptoOptions, history }, sessionId, rawSession))
      : await resolveExactSessionOrCredentialCryptoContext(cryptoOptions, sessionId, rawSession);
    if (!crypto) return createSessionBoardFailureV1('encryption_material_unavailable');
    const layoutAddress = { owner: 'host' as const, namespace: 'surface' as const, kind: 'layout.v1' as const, localId: 'layout' };
    const readLayout = async () => {
      const stored = await readSessionSystemRecordV1({ ...transport, address: layoutAddress });
      return stored ? { revision: stored.revision, document: SessionBoardLayoutV1Schema.parse(openSessionSystemRecord(crypto, stored).content) } : null;
    };
    if (actionId === 'session.board.get') {
      const args = SessionBoardGetInputV1Schema.parse(common);
      if ('projection' in args) return { v: 1 as const, serverId, sessionId, count: countSessionBoardPlacedItemsV1((await readLayout())?.document ?? null) };
      const layout = args.itemIds !== undefined && decision.state !== 'enabled' ? null : await readLayout();
      const listItems = (query: Readonly<{ limit?: number; cursor?: string | null }>) => listSessionSystemRecordsV1({
        ...transport, query: SessionSystemRecordListQuerySchema.parse({ owner: 'host', namespace: 'surface', kind: 'item.v1', ...query }),
      });
      const page = args.itemIds === undefined ? await listItems({ limit: args.limit, cursor: args.cursor }) : null;
      const selection = args.itemIds === undefined ? null : await readSessionBoardRequestedItemsV1({
        itemIds: args.itemIds,
        signal,
        list: async query => ({ ok: true, value: await listItems(query) }),
        read: async localId => ({ ok: true, value: await readSessionSystemRecordV1({
          ...transport, address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId },
        }) }),
      });
      if (selection && !selection.ok) return selection;
      const records = page?.records ?? selection?.value ?? [];
      const entries: SessionBoardReadProjectionEntryV1[] = [];
      for (const record of records) {
        if (!record) { entries.push({ status: 'unavailable' }); continue; }
        try {
          const item = SessionSurfaceItemV1StoredSchema.parse(openSessionSystemRecord(crypto, record).content);
          entries.push({ status: 'ready', itemId: record.address.localId, revision: record.revision, item });
        } catch { entries.push({ status: 'unavailable' }); }
      }
      return projectSessionBoardGetResultV1({ serverId, sessionId, layout, entries, ownsSession,
        ...(args.itemIds !== undefined ? { requestedItemIds: args.itemIds } : {}),
        ...(includeWidgetItems ? { includeWidgetItems } : {}),
        incomplete: page?.hasNext === true,
        capabilities: { readTranscript: capabilities.readTranscript, editSessionRecords: capabilities.editSessionRecords },
        page: { cursor: page?.nextCursor ?? null, hasNext: page?.hasNext ?? false },
      });
    }
    if (actionId === 'session.board.layout.update' || actionId === 'session.board.item.remove') {
      const args = actionId === 'session.board.layout.update' ? SessionBoardLayoutUpdateInputV1Schema.parse(common) : SessionBoardItemRemoveInputV1Schema.parse(common);
      if ('itemId' in args && args.expectedLayoutRevision === undefined) {
        const result = await put(actionId, sessionId, { operation: 'remove_item', itemId: args.itemId,
          expectedItemRevision: args.expectedItemRevision }, args, context, signal);
        if (!result.ok) return result;
        return SessionBoardMutationActionResultV1Schema.parse({ v: 1, serverId, sessionId, result: result.result, destination: null });
      }
      const current = await readLayout();
      if ((current?.revision ?? null) !== args.expectedLayoutRevision) {
        return projectSessionBoardActionFailureV1({
          error: 'session_board_revision_conflict',
          currentLayoutRevision: current?.revision ?? null,
        });
      }
      const layout = current?.document ?? { v: 1 as const, tabs: [] };
      const edit = 'operation' in args ? applySessionBoardLayoutOperationV1(layout, args.operation) : removeSessionBoardItemPlacementsV1(layout, args.itemId);
      if (!edit.ok) return createSessionBoardFailureV1(edit.error);
      let itemPlacementParticipant: SessionBoardItemPlacementParticipantV1 | undefined;
      if ('operation' in args && args.operation.op === 'item.place') {
        const participant = await readSessionSystemRecordV1({
          ...transport,
          address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: args.operation.itemId },
        });
        if (!participant) return createSessionBoardFailureV1('session_board_item_not_found');
        itemPlacementParticipant = {
          itemId: args.operation.itemId,
          expectedItemRevision: participant.revision,
        };
      }
      const result = await put(actionId, sessionId, { operation: 'operation' in args ? 'update_layout' : 'remove_item', expectedLayoutRevision: args.expectedLayoutRevision,
        layoutContent: sealSessionSystemRecordContent(crypto, validateSessionSystemRecordOpenedContent(layoutAddress, edit.layout, 'plugin_session_record_invalid_request')),
        ...(itemPlacementParticipant ? { itemPlacementParticipant } : {}),
        ...('itemId' in args ? { itemId: args.itemId, expectedItemRevision: args.expectedItemRevision } : {}),
      }, args, context, signal);
      if (!result.ok) return result;
      return SessionBoardMutationActionResultV1Schema.parse({ v: 1, serverId, sessionId, result: result.result, destination: null });
    }
    const args = SessionBoardItemUpsertInputV1Schema.parse(common);
    const itemAddress = { owner: 'host' as const, namespace: 'surface' as const, kind: 'item.v1' as const, localId: args.itemId };
    const current = await readSessionSystemRecordV1({ ...transport, address: itemAddress });
    if ((current?.revision ?? null) !== args.expectedItemRevision) {
      return projectSessionBoardActionFailureV1({
        error: 'session_board_revision_conflict',
        currentItemRevision: current?.revision ?? null,
      });
    }
    const prepared = await sessionBoardPrepareItem({ input: args, context, signal });
    if ('ok' in prepared) return SessionBoardActionFailureV1Schema.parse(prepared);
    if (!('item' in prepared)) return createSessionBoardFailureV1('session_board_invalid');
    const authoredItem: SessionSurfaceItemV1 = SessionSurfaceItemV1Schema.parse(prepared.item);
    let itemDestination = args.destination;
    let previous: SessionSurfaceItemV1 | null = null;
    if (current) {
      previous = SessionSurfaceItemV1StoredSchema.parse(openSessionSystemRecord(crypto, current).content);
      itemDestination = previous.destination;
      if (!isSessionSurfaceItemSourceCompatible(previous, { ...authoredItem, destination: itemDestination })) return createSessionBoardFailureV1('session_board_source_conflict');
    }
    let layout: SessionBoardLayoutV1 | null = null;
    let expectedLayoutRevision: string | null = null;
    if (args.placement) {
      const currentLayout = await readLayout();
      const document = currentLayout?.document ?? { v: 1 as const, tabs: [] };
      expectedLayoutRevision = currentLayout?.revision ?? null;
      if (args.expectedLayoutRevision !== undefined && args.expectedLayoutRevision !== expectedLayoutRevision) {
        return projectSessionBoardActionFailureV1({ error: 'session_board_revision_conflict', currentLayoutRevision: expectedLayoutRevision });
      }
      const edited = applySessionBoardItemPlacementV1(document, { itemId: args.itemId, placement: args.placement });
      if (!edited.ok) return createSessionBoardFailureV1(edited.error);
      layout = edited.layout;
    }
    const item = withSessionSurfaceItemPersonV1({ item: { ...authoredItem, destination: itemDestination }, previous, context,
      ownsSession: rawSession.effectiveAccess?.level === 'owner' });
    const itemContent = sealSessionSystemRecordContent(crypto, validateSessionSystemRecordOpenedContent(itemAddress, item, 'plugin_session_record_invalid_request'));
    const request = SessionBoardMutationV1Schema.parse({ operation: 'upsert_item', itemId: args.itemId, expectedItemRevision: args.expectedItemRevision, itemContent,
      destination: itemDestination,
      ...(layout ? { placement: { expectedLayoutRevision, layoutContent: sealSessionSystemRecordContent(crypto,
        validateSessionSystemRecordOpenedContent(layoutAddress, layout, 'plugin_session_record_invalid_request')) } } : {}),
    });
    const result = await put(actionId, sessionId, request, args,
      args.copySource ? { ...boardContext, authority: 'account_automation' } : boardContext, signal);
    if (!result.ok) return result;
    return SessionBoardMutationActionResultV1Schema.parse({ v: 1, serverId, sessionId, result: result.result,
      itemDestination,
      destination: layout && args.placement
        ? resolveSessionBoardItemPlacementDestinationV1(layout, { itemId: args.itemId, placement: args.placement })
        : null,
    });
  };
  return { sessionBoardPrepareItem, sessionBoardAction: async (args) => {
    try {
      return await sessionBoardAction(args);
    } catch (error) {
      // Record reads reach here too. The shared projection already knows the producer's typed
      // codes, the connection-establishment codes that mean `offline`, and the feature refusal
      // that must carry its operation, so this host adds no second failure table.
      return projectSessionBoardAdapterFailureV1(
        error,
        args.signal?.aborted === true ? 'cancelled' : 'server_error',
        args.actionId,
      );
    }
  } };
}
