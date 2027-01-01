import { randomUUID } from 'node:crypto';
import { setApprovalTraceArtifactId, timeWebLatencyPhase } from '@/daemon/externalActions/webLatencyTrace';

import { approvalArtifactBodyMatchesHeaderV1, buildApprovalRequestArtifactHeaderV1, listApprovalArtifactsV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { APPROVAL_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { decideApprovalRequestTransition, settleApprovalRequestReplayInputs } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { ApprovalRequestV2StatusSchema, isApprovalResultPublicationStatusV1 } from '@happier-dev/protocol/approvals/approvalRequestStatus';
import { needsMachineApprovalResultPublicationV1 } from '@happier-dev/protocol/approvals/approvalSessionResultPublicationV1';
import type { ApprovalRequest, TargetActionApprovalRequestV1, PromptLibraryArtifactStore } from '@happier-dev/protocol';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

import type { StoredCredentials } from '@/persistence';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import {
  createConnectedServiceCredentialApi,
  type AccountEncryptionModeReadOptions,
  type ConnectedServiceAccountEncryptionMode,
} from '@/api/client/connectedServiceCredentialApi';
import { createAccountArtifactStore, type AccountArtifact, type ArtifactQueryHintFeatures, type ArtifactRequestAuthorizationHeaders } from '@/api/artifacts/accountArtifactStore';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { requesterAccountEncryptionMode } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { PromptLibraryStoredArtifact } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import { createCliPromptLibraryStore } from '@/settings/prompts/promptLibraryStore';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { configuration } from '@/configuration';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { ArtifactFolderActionPortV1 } from '@happier-dev/protocol/prompts/library/promptFolderActionsV1';
import type { SkillRulesActionPortV1 } from '@happier-dev/protocol/prompts/library/skillRulesActionsV1';
import { readSkillLibraryCatalog } from '@happier-dev/protocol/prompts/library/skills/readSkillLibraryCatalog';
import { readAccountPluginSkills } from '@/prompts/skills/library/readAccountPluginSkills';
import type { SkillActionPortV1 } from '@happier-dev/protocol/prompts/library/skills/skillActionOperations';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';

import { createCliApprovalCreation, type WorkflowDiscussionReplyApprovalSubject } from './creation';
import { createTargetActionApprovalLifecycle } from './targetActionLifecycle';
import { recoverExecutingApprovals } from './recoverExecuting';

/** One adaptation of an already-readable Account Artifact for the Prompt owner. */
export function projectAccountArtifactToPromptLibraryStoredArtifact(artifact: AccountArtifact | null): PromptLibraryStoredArtifact | null {
  if (!artifact || typeof artifact.body !== 'string') return null;
  return { id: artifact.artifactId, revision: artifact.revision, header: artifact.header, body: artifact.body,
    ...(artifact.provenance ? { provenance: artifact.provenance } : {}),
    ...(artifact.authoredBy ? { authoredBy: artifact.authoredBy } : {}),
    owned: artifact.access === 'owner', access: artifact.access, owner: artifact.owner,
    ownerDisplayName: artifact.ownerDisplayName, canDelete: artifact.canDelete };
}

function normalizeArtifactServerId(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function approvalArtifactMatchesServerScope(
  header: Record<string, unknown>,
  serverId: string | null,
): boolean {
  if (!serverId) return true;
  return normalizeArtifactServerId(header.serverId) === serverId;
}

function readBuiltInApprovalArtifact(header: Record<string, unknown>, body: unknown): ApprovalRequest | null {
  if (typeof body !== 'string') return null;
  const parsed = approvalArtifactBodyMatchesHeaderV1(header, body);
  return parsed?.family === 'built_in' ? parsed.request : null;
}

type ApprovalReplayPage = Readonly<{
  changes: readonly Readonly<{ entityId: string; hint?: unknown }>[];
  machineId: string;
  signal: AbortSignal;
}>;

export function createCliApprovalsArtifactStore(params: Readonly<{
  credentials: StoredCredentials;
  serverId?: string;
  serverIdentityId?: string;
  serverHttpBaseUrl?: string;
  operationContext?: SavedSecretOperationContextV1;
  resolveServerFeaturesSnapshot?: ArtifactQueryHintFeatures;
  getAccountEncryptionMode?: (options?: AccountEncryptionModeReadOptions) => Promise<ConnectedServiceAccountEncryptionMode>;
  approvalAuthorizationHeaders?: ArtifactRequestAuthorizationHeaders;
  /** This store belongs to one deciding invocation and will consume its own preview basis. */
  retainTargetDecisionBasis?: true;
  /** The deciding requester's App carried this one Ask's key; the store opens nothing else with it. */
  openedAsk?: NonNullable<Parameters<typeof createAccountArtifactStore>[0]['reviewKey']>;
}>): Readonly<{
  approvalsList: NonNullable<import('@happier-dev/protocol').ActionExecutorDeps['approvalsList']>;
  approvalsCreate: NonNullable<import('@happier-dev/protocol').ActionExecutorDeps['approvalsCreate']>;
  approvalsReadContinuation: NonNullable<import('@happier-dev/protocol').ActionExecutorDeps['approvalsReadContinuation']>;
  approvalsGet: NonNullable<import('@happier-dev/protocol').ActionExecutorDeps['approvalsGet']>;
  screenApprovalReplayPage(input: ApprovalReplayPage): Promise<PromiseSettledResult<boolean>[]>;
  approvalsUpdate: NonNullable<import('@happier-dev/protocol').ActionExecutorDeps['approvalsUpdate']>;
  findWorkflowDiscussionReplyApproval(subject: WorkflowDiscussionReplyApprovalSubject,
    options?: Readonly<{ signal?: AbortSignal }>): Promise<Readonly<{ artifactId: string }> | null>;
  findOpenPluginDevelopmentApproval(input: Parameters<ReturnType<typeof createCliApprovalCreation>['readOpenPluginDevelopmentApproval']>[0]): Promise<string | null>;
  /** Closes the request for a development install that went ahead without it. */
  withdrawOpenPluginDevelopmentApproval(input: Parameters<ReturnType<typeof createCliApprovalCreation>['readOpenPluginDevelopmentApproval']>[0]): Promise<void>;
  readPluginChangeApprovalRetirement: ReturnType<typeof createCliApprovalCreation>['readPluginChangeApprovalRetirement'];
  targetActionApprovalsCreate(args: Readonly<{ request: TargetActionApprovalRequestV1;
    onReady?: (created: Readonly<{ artifactId: string; request: TargetActionApprovalRequestV1 }>) => void;
  }>): Promise<Readonly<{ artifactId: string; request: TargetActionApprovalRequestV1 }>>;
  targetActionApprovalsGet(args: Readonly<{ artifactId: string }>): Promise<TargetActionApprovalRequestV1 | null>;
  targetActionApprovalsUpdate(args: Parameters<ReturnType<typeof createTargetActionApprovalLifecycle>['targetActionApprovalsUpdate']>[0]
    & Readonly<{ initialRead?: Readonly<{ request: unknown }> }>): Promise<Readonly<{ ok: true } | { ok: false; errorCode: string; error: string }>>;
  createTargetActionExecutionUpdater: ReturnType<typeof createTargetActionApprovalLifecycle>['createTargetActionExecutionUpdater'];
  approvalsRecoverExecuting(args: Readonly<{ machineId: string }>): ReturnType<typeof recoverExecutingApprovals>;
  promptLibraryStore: PromptLibraryArtifactStore;
  promptLibraryStoreForAuthorization: (authorizationHeaders: ArtifactRequestAuthorizationHeaders) => PromptLibraryArtifactStore;
  skillRules: SkillRulesActionPortV1;
  skillRulesForAuthorization: (authorizationHeaders: ArtifactRequestAuthorizationHeaders) => SkillRulesActionPortV1;
  readPluginSkills: NonNullable<SkillActionPortV1['readPluginSkills']>;
}> {
  const accountModeApi = params.getAccountEncryptionMode
    ? null
    : createConnectedServiceCredentialApi(params.credentials);
  const getAccountEncryptionMode = params.getAccountEncryptionMode
    ?? ((options?: AccountEncryptionModeReadOptions) => accountModeApi!.getAccountEncryptionMode(options));
  const readOnlyAccountEncryptionMode = (signal?: AbortSignal) => timeWebLatencyPhase('approval.account_mode', async () => {
    if (params.getAccountEncryptionMode) return params.getAccountEncryptionMode({ signal });
    try {
      return (await readAccountEncryptionCurrentnessForRead({ credentials: params.credentials, token: params.credentials.token,
        serverBaseUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(), signal })).mode;
    } catch (error) {
      // Older Homes expose persisted mode without the currentness projection.
      if (signal?.aborted || classifyServerEndpointError(error).statusCode !== 404) throw error;
      return getAccountEncryptionMode({ signal, usage: 'fresh-authority', throwOnTransportError: true });
    }
  });
  const { heldWorkflowRun: heldRun } = params.credentials;
  const rawAccountArtifactStore = createAccountArtifactStore({
    credentials: params.credentials,
    ...(params.openedAsk ? { reviewKey: params.openedAsk } : {}),
    ...(heldRun?.birth.questionKey && params.serverIdentityId
      ? { workflowQuestions: { key: heldRun.birth.questionKey, run: { homeId: params.serverIdentityId, runId: heldRun.runId } } } : {}),
    serverIdentityId: params.serverIdentityId,
    readOnlyAccountEncryptionMode,
    resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot
      ?? (() => fetchServerFeaturesSnapshot({ serverUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl() })),
    getAccountEncryptionMode: options => timeWebLatencyPhase('approval.account_mode', () => getAccountEncryptionMode(options)),
  });
  type ApprovalUpdateHandle = NonNullable<Awaited<ReturnType<typeof rawAccountArtifactStore.readForUpdate>>>;
  const decisionBasis = params.retainTargetDecisionBasis && !params.approvalAuthorizationHeaders
    ? new WeakMap<object, ApprovalUpdateHandle>() : undefined;
  const wrapApprovalUpdateHandle = (handle: ApprovalUpdateHandle): ApprovalUpdateHandle => ({
    ...handle,
    update: async (content) => {
      const updated = await timeWebLatencyPhase('approval.artifact.update', () => handle.update(content));
      return updated.ok ? { ...updated, next: wrapApprovalUpdateHandle(updated.next) } : updated;
    },
  });
  const MAX_CACHED_APPROVAL_UPDATE_HANDLES = 32;
  const approvalUpdateBasisByArtifactId = new Map<string, ApprovalUpdateHandle>();
  const rememberApprovalUpdateBasis = (artifactId: string, handle: ApprovalUpdateHandle) => {
    approvalUpdateBasisByArtifactId.delete(artifactId);
    approvalUpdateBasisByArtifactId.set(artifactId, handle);
    while (approvalUpdateBasisByArtifactId.size > MAX_CACHED_APPROVAL_UPDATE_HANDLES) {
      const oldestKey = approvalUpdateBasisByArtifactId.keys().next().value;
      if (oldestKey === undefined) break;
      approvalUpdateBasisByArtifactId.delete(oldestKey);
    }
  };
  const takeApprovalUpdateBasis = (artifactId: string): ApprovalUpdateHandle | null => {
    const handle = approvalUpdateBasisByArtifactId.get(artifactId) ?? null;
    if (handle) approvalUpdateBasisByArtifactId.delete(artifactId);
    return handle;
  };
  const accountArtifactStore = { ...rawAccountArtifactStore,
    read: (...args: Parameters<typeof rawAccountArtifactStore.read>) => timeWebLatencyPhase('approval.artifact.read', () => rawAccountArtifactStore.read(...args)),
    update: (...args: Parameters<typeof rawAccountArtifactStore.update>) => timeWebLatencyPhase('approval.artifact.update', () => rawAccountArtifactStore.update(...args)),
    readForUpdate: async (artifactId: string, options?: Parameters<typeof rawAccountArtifactStore.readForUpdate>[1]) => {
      const current = await timeWebLatencyPhase('approval.artifact.read', () =>
        rawAccountArtifactStore.readForUpdate(artifactId, { ...options, prepareRecipients: false }));
      return current ? wrapApprovalUpdateHandle(current) : null;
    },
  };
  // Decisions read current content under the Artifact's normal access/mode
  // checks. Recipient repair is a separate write, owned by creation/rejoin and
  // the explicit requester-recipient preparation below, not decision authority.
  const readApprovalArtifact = (artifactId: string) => accountArtifactStore.read(artifactId, { prepareRecipients: false,
    ...(params.approvalAuthorizationHeaders ? { authorizationHeaders: params.approvalAuthorizationHeaders } : {}) });
  const prepareRequesterRecipient = async (artifactId: string,
    subject: import('@happier-dev/protocol/approvals/approvalRequestV1').ApprovalRequesterConfirmationV1 | undefined): Promise<void> => {
    if (!subject) return;
    const { preparation } = await accountArtifactStore.prepareApprovalRequesterRecipient({ artifactId,
      requesterAccountId: subject.requesterAccountId, sessionId: subject.personaSessionRef.sessionId });
    if (preparation) void import('@/ui/logger').then(({ logger }) => {
      logger.warnLocalFile('[Approval requester key pending]', { artifactId });
    }).catch(() => undefined);
  };
  const creation = createCliApprovalCreation({ accountArtifactStore: {
    read: (artifactId, options) => accountArtifactStore.read(artifactId, { ...options,
      ...(params.approvalAuthorizationHeaders ? { authorizationHeaders: params.approvalAuthorizationHeaders } : {}) }),
    ...(params.approvalAuthorizationHeaders ? {} : {
      readMany: (...args: Parameters<typeof accountArtifactStore.readMany>) =>
        timeWebLatencyPhase('approval.artifact.read', () => accountArtifactStore.readMany(...args)),
    }),
    create: input => accountArtifactStore.create({ ...input,
      ...(params.approvalAuthorizationHeaders ? { authorizationHeaders: params.approvalAuthorizationHeaders } : {}) }),
    resolvePrivateSourceId: occurrence => accountArtifactStore.resolvePrivateSourceId(occurrence, {
      authorizationHeaders: params.approvalAuthorizationHeaders,
    }),
  }, prepareRequesterRecipient,
    getAccountId: () => readAccountIdFromToken(params.credentials.token) });
  const targetLifecycle = createTargetActionApprovalLifecycle({ accountArtifactStore, newId: randomUUID,
    getAccountId: () => readAccountIdFromToken(params.credentials.token), prepareRequesterRecipient });
  const folderBaseUrl = params.operationContext?.serverHttpBaseUrl ?? params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const folderStore = runWithServerHttpBaseUrl(folderBaseUrl,
    () => createCliPromptLibraryStore({ credentials: params.credentials, operationContext: params.operationContext }));
  const folderScopeKey = runWithServerHttpBaseUrl(folderBaseUrl,()=>resolveAccountSettingsScopeKey(params.credentials));
  const folderLifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  const readPluginSkills: NonNullable<SkillActionPortV1['readPluginSkills']> = (signal, skillIds) => readAccountPluginSkills({
    credentials: params.credentials, serverHttpBaseUrl: folderBaseUrl, signal, skillIds, availableOnly: true,
    settings: (params.operationContext ? params.operationContext.readSnapshot() : getActiveAccountSettingsSnapshot())?.settings,
    isCurrent: async () => { folderStore.assertCurrent(); return params.operationContext ? params.operationContext.isCurrent() : true; },
  });
  const organization: ArtifactFolderActionPortV1 = {
    serverId: params.serverId ?? configuration.activeServerId,
    assertCurrent: folderStore.assertCurrent,
    readLibraryItem: (id, signal) => runWithServerHttpBaseUrl(folderBaseUrl, async () =>
      projectAccountArtifactToPromptLibraryStoredArtifact(await accountArtifactStore.read(id, { signal, prepareRecipients: false }))),
    readCatalog: async (signal, key = 'folders') => runWithServerHttpBaseUrl(folderBaseUrl, async () => {
      folderStore.assertCurrent(); signal?.throwIfAborted();
      const projection = await folderStore.readCatalog(signal, key);
      folderStore.assertCurrent(); signal?.throwIfAborted();
      return projection;
    }),
    writeRecord: async (input, signal) => runWithServerHttpBaseUrl(folderBaseUrl, async () => {
      folderStore.assertCurrent(); signal?.throwIfAborted();
      const transport = createCliPromptLibraryStore({ credentials: params.credentials, signal, operationContext: params.operationContext });
      const result = await transport.writeRecord(input);
      if (result.status === 'updated') {
        try {
          const { refreshActivePromptLibraryCatalogAfterChange,prepareActivePromptLibraryRecord } = await import('@/settings/prompts/hydratePromptLibraryCatalog');
          if(params.operationContext)await prepareActivePromptLibraryRecord({credentials:params.credentials,scopeKey:folderScopeKey,
            lifetimeToken:folderLifetimeToken,key:input.record.key,operationContext:params.operationContext});
          else await refreshActivePromptLibraryCatalogAfterChange({ credentials: params.credentials, scopeKey: folderScopeKey,
            lifetimeToken: folderLifetimeToken });
        } catch { /* A durable row receipt survives publication failure or caller cancellation. */ }
      }
      return result;
    }),
    readArtifactHeaders: async (artifactIds, signal) => runWithServerHttpBaseUrl(folderBaseUrl, async () => {
      folderStore.assertCurrent(); signal?.throwIfAborted();
      const results = await accountArtifactStore.readHeaders(artifactIds, { signal, prepareRecipients: false });
      folderStore.assertCurrent(); signal?.throwIfAborted();
      return results.flatMap(result => {
        if (result.status === 'rejected') throw result.reason;
        const artifact = result.value;
        return artifact ? [{ artifactId: artifact.artifactId, header: artifact.header, owned: artifact.access === 'owner' }] : [];
      });
    }),
  };

  const readAuthorizationAccountMode = (authorizationHeaders: ArtifactRequestAuthorizationHeaders) => async () => {
    const headers = await authorizationHeaders({ method: 'GET', path: '/v1/account/encryption/currentness' });
    return headers[requesterAccountEncryptionMode] ?? 'unknown';
  };
  const createPromptLibraryStore = (authorizationHeaders?: ArtifactRequestAuthorizationHeaders): PromptLibraryArtifactStore => ({
      organization: authorizationHeaders ? { ...organization,
        readLibraryItem: (id, signal) => runWithServerHttpBaseUrl(folderBaseUrl, async () =>
          projectAccountArtifactToPromptLibraryStoredArtifact(await accountArtifactStore.read(id, { signal, prepareRecipients: false, authorizationHeaders }))),
      } : organization,
      list: async (options) => {
        const page = await accountArtifactStore.list(options,
          authorizationHeaders ? readAuthorizationAccountMode(authorizationHeaders) : undefined, authorizationHeaders);
        return { items: page.items.map((artifact) => ({ id: artifact.artifactId, header: artifact.header, updatedAtMs: artifact.updatedAt, owned: artifact.access === 'owner',
          owner: artifact.owner, ownerDisplayName: artifact.ownerDisplayName,
          ...(artifact.bodyVersion === undefined ? {} : { revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion } }),
          ...(artifact.provenance ? { provenance: artifact.provenance } : {}) })),
          coverage: page.coverage, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
      },
      read: async (artifactId, options) => {
        const artifact = await accountArtifactStore.read(artifactId, { ...options,
          ...(authorizationHeaders ? { authorizationHeaders } : {}) });
        return projectAccountArtifactToPromptLibraryStoredArtifact(artifact);
      },
      readHeadersByIds: async (ids, options) => {
        const results = await accountArtifactStore.readHeaders(ids, { ...options, prepareRecipients: false,
          ...(authorizationHeaders ? { authorizationHeaders } : {}) });
        return Promise.allSettled(results.map(async result => {
          if (result.status === 'rejected') throw result.reason;
          const artifact = result.value;
          if (!artifact) return null;
          if (artifact.bodyVersion === undefined) throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
          return { id: artifact.artifactId, header: artifact.header, body: null,
            revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion },
            ...(artifact.provenance ? { provenance: artifact.provenance } : {}),
            ...(artifact.authoredBy ? { authoredBy: artifact.authoredBy } : {}),
            owned: artifact.access === 'owner', access: artifact.access, owner: artifact.owner, ownerDisplayName: artifact.ownerDisplayName };
        }));
      },
      create: async ({ header, body, owner, savedBy, memoryDecisionSource, creationSource, signal }) => {
        const created = await accountArtifactStore.create({ header, body, ...(owner ? { owner } : {}), savedBy, memoryDecisionSource, creationSource, signal,
          includeAcknowledgedContent: creationSource !== undefined,
          ...(authorizationHeaders ? { authorizationHeaders } : {}) });
        if (creationSource === undefined) return created;
        if (!created.acknowledged) throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
        return { artifactId: created.artifactId, revision: created.revision, acknowledgedBody: created.acknowledged.body };
      },
      update: async ({ artifactId, expectedRevision, header, body, savedBy, memoryDecisionSource, signal }) => {
        const updated = await accountArtifactStore.update({ artifactId,
          expectedRevision, header, body, savedBy, memoryDecisionSource, signal,
          ...(authorizationHeaders ? { authorizationHeaders } : {}) });
        if (!updated.ok) throw createActionExecuteFailureError(updated);
        return { revision: updated.revision };
      },
      delete: async ({ artifactId, expectedRevision, signal }) => {
        const deleted = await accountArtifactStore.delete(artifactId, { expectedRevision, signal,
          ...(authorizationHeaders ? { authorizationHeaders } : {}) });
        if (!deleted.ok) throw createActionExecuteFailureError(deleted);
      },
    });
  const createSkillRules = (authorizationHeaders?: ArtifactRequestAuthorizationHeaders): SkillRulesActionPortV1 => {
    const library = createPromptLibraryStore(authorizationHeaders);
    return {
      ...library.organization!,
      listSkills: (signal, skillIds) => runWithServerHttpBaseUrl(folderBaseUrl, async () => {
        folderStore.assertCurrent(); signal?.throwIfAborted();
        const artifactStore = authorizationHeaders ? {
          ...accountArtifactStore,
          read: (artifactId: string, options?: Readonly<{ signal?: AbortSignal }>) =>
            accountArtifactStore.read(artifactId, { ...options, authorizationHeaders }),
          readMany: (ids: readonly string[], options?: Readonly<{ signal?: AbortSignal }>) =>
            accountArtifactStore.readMany(ids, { ...options, authorizationHeaders }),
          list: (options: Parameters<typeof accountArtifactStore.list>[0]) =>
            accountArtifactStore.list(options, readAuthorizationAccountMode(authorizationHeaders), authorizationHeaders),
        } : accountArtifactStore;
        const skills = await readSkillLibraryCatalog({ ...artifactStore, readPluginSkills }, signal, skillIds);
        folderStore.assertCurrent(); signal?.throwIfAborted();
        return skills;
      }),
      ruleWriteContext: () => ({ nowMs: Date.now(), newId: randomUUID }),
    };
  };
  const store: ReturnType<typeof createCliApprovalsArtifactStore> = {
    promptLibraryStore: createPromptLibraryStore(),
    promptLibraryStoreForAuthorization: createPromptLibraryStore,
    readPluginSkills,
    skillRules: createSkillRules(),
    skillRulesForAuthorization: createSkillRules,
    ...targetLifecycle,
    targetActionApprovalsUpdate: ({ initialRead, ...update }) => {
      const preview = initialRead?.request;
      const basis = preview && typeof preview === 'object' ? decisionBasis?.get(preview) : undefined;
      const matches = basis?.artifact.artifactId === update.artifactId;
      if (matches && preview && typeof preview === 'object') decisionBasis?.delete(preview);
      return targetLifecycle.targetActionApprovalsUpdate(update, matches ? basis : undefined);
    },
    approvalsRecoverExecuting: ({ machineId }) => recoverExecutingApprovals({ machineId, accountArtifactStore,
      approvalsUpdate: store.approvalsUpdate, targetActionApprovalsUpdate: store.targetActionApprovalsUpdate }),
    approvalsList: args => listApprovalArtifactsV1({ ...args,
      readPage: options => accountArtifactStore.list(options,
        params.approvalAuthorizationHeaders ? readAuthorizationAccountMode(params.approvalAuthorizationHeaders)
          : () => readOnlyAccountEncryptionMode(options.signal), params.approvalAuthorizationHeaders),
      read: readApprovalArtifact,
    }),

    ...creation,
    findOpenPluginDevelopmentApproval: async input => (await creation.readOpenPluginDevelopmentApproval(input))?.pendingChangeId ?? null,
    withdrawOpenPluginDevelopmentApproval: async input => {
      const open = await creation.readOpenPluginDevelopmentApproval(input);
      if (!open) return;
      const result = await store.approvalsUpdate({ artifactId: open.artifactId, expectedStatus: 'open', serverId: params.serverId ?? null,
        request: { ...settleApprovalRequestReplayInputs(open.request), status: 'canceled',
          updatedAtMs: Math.max(Date.now(), open.request.updatedAtMs) } });
      if (!result.ok) throw Object.assign(new Error(result.error), { code: result.errorCode });
    },

    screenApprovalReplayPage: async ({ changes, machineId, signal }) => {
      const artifactIds = [...new Set(changes.map(change => change.entityId))];
      const options = { signal, prepareRecipients: false,
        ...(params.approvalAuthorizationHeaders ? { authorizationHeaders: params.approvalAuthorizationHeaders } : {}) } as const;
      const headers = await rawAccountArtifactStore.readHeaders(artifactIds, options);
      const headersById = new Map(artifactIds.map((id, index) => [id, headers[index]!] as const));
      const screen = changes.map(change => {
        const read = headersById.get(change.entityId);
        if (read?.status !== 'fulfilled' || !read.value) return undefined;
        const { header, headerVersion, bodyVersion } = read.value;
        const revision = readRecord(readRecord(change.hint).artifactContentRevision);
        if (typeof bodyVersion !== 'number' || headerVersion !== revision.headerVersion || bodyVersion !== revision.bodyVersion) return undefined;
        const status = ApprovalRequestV2StatusSchema.safeParse(header.approvalStatus);
        return (header.kind === APPROVAL_ARTIFACT_KINDS_V1.builtIn || header.kind === APPROVAL_ARTIFACT_KINDS_V1.targetAction)
          && status.success && !isApprovalResultPublicationStatusV1(status.data) ? false as const : undefined;
      });
      const wantsBody = [...new Set(changes.filter((change, index) => screen[index] !== false
        && headersById.get(change.entityId)?.status === 'fulfilled').map(change => change.entityId))];
      const rateLimit = headers.find((read): read is PromiseRejectedResult => read.status === 'rejected'
        && classifyServerEndpointError(read.reason, { allowMessageHeuristics: false, allowRetryableHint: false }).kind === 'rate_limited');
      const bodies = rateLimit ? [] : await rawAccountArtifactStore.readMany(wantsBody, { ...options, fallbackToExact: false });
      const bodiesById = new Map(wantsBody.map((id, index) => [id, bodies[index]!] as const));
      return changes.map((change, index) => {
        if (screen[index] === false) return { status: 'fulfilled', value: false };
        if (rateLimit) return rateLimit;
        const read = bodiesById.get(change.entityId);
        if (read?.status === 'rejected') return read;
        const artifact = read?.value;
        const approved = artifact && approvalArtifactBodyMatchesHeaderV1(artifact.header, artifact.body);
        // Unknowns and possible deliveries go through the incumbent exact read and
        // CAS. A batch observation never admits the publication or its authority.
        return { status: 'fulfilled', value: !approved || needsMachineApprovalResultPublicationV1(approved, machineId) };
      });
    },

    approvalsGet: async ({ artifactId, serverId, requireAccountApprovalKey }) => {
      setApprovalTraceArtifactId(artifactId);
      approvalUpdateBasisByArtifactId.delete(artifactId);
      const current = await accountArtifactStore.readForUpdate(artifactId, {
        prepareRecipients: false, requireAccountApprovalKey,
        ...(params.approvalAuthorizationHeaders ? { authorizationHeaders: params.approvalAuthorizationHeaders } : {}),
      });
      if (!current) return null;
      const { artifact } = current;
      const header = artifact.header;
      if (!header) return null;
      const body = artifact.body;
      if (typeof body !== 'string') return null;

      const parsed = approvalArtifactBodyMatchesHeaderV1(header, body);
      if (parsed?.family === 'built_in' && parsed.request.v === 1
        && !approvalArtifactMatchesServerScope(header, normalizeArtifactServerId(serverId))) {
        return null;
      }
      if (parsed?.family === 'built_in') {
        rememberApprovalUpdateBasis(artifactId, current);
      }
      if (parsed?.family === 'target_action' && artifact.access === 'owner') {
        decisionBasis?.set(parsed.request, current);
      }
      return parsed?.request ?? null;
    },

    approvalsUpdate: async ({ artifactId, request, serverId, expectedStatus }) => {
      setApprovalTraceArtifactId(artifactId);
      const readFresh = () => accountArtifactStore.readForUpdate(artifactId, {
        ...(params.approvalAuthorizationHeaders ? { authorizationHeaders: params.approvalAuthorizationHeaders } : {}),
      });
      const evaluateBasis = (current: ApprovalUpdateHandle) => {
        const { artifact } = current;
        const existingHeader = artifact.header;
        if (!existingHeader) {
          return { ok: false as const, result: { ok: false, errorCode: 'not_found', error: 'artifact_not_found', writeCommitted: false as const } };
        }
        const existingBody = artifact.body;
        const existing = readBuiltInApprovalArtifact(existingHeader, existingBody);
        if (existing?.v === 1 && !approvalArtifactMatchesServerScope(existingHeader, normalizeArtifactServerId(serverId))) {
          return { ok: false as const, result: { ok: false, errorCode: 'not_found', error: 'artifact_not_found', writeCommitted: false as const } };
        }
        if (!existing) {
          return {
            ok: false as const,
            result: {
              ok: false,
              errorCode: 'subject_mismatch',
              error: 'approval_request_subject_mismatch',
              writeCommitted: false as const,
            },
          };
        }
        // The Protocol subject/transition owner is shared with the UI adapter:
        // immutable subject (settlements may only apply the Action's declared
        // input projection), the lifecycle edges, and the refusal of a repeated
        // `executing` claim. This store only commits against the revision it read.
        const transition = decideApprovalRequestTransition(existing, request, { expectedStatus });
        if (!transition.ok) return { ok: false as const, result: { ...transition, writeCommitted: false as const } };
        if (!transition.changed) return { ok: false as const, result: { ok: true as const } };
        return { ok: true as const, current, existing, existingHeader };
      };

      let fromCache = false;
      let current = takeApprovalUpdateBasis(artifactId);
      if (current) {
        fromCache = true;
      } else {
        current = await readFresh();
      }
      if (!current) return { ok: false, errorCode: 'not_found', error: 'artifact_not_found', writeCommitted: false as const };

      let evaluation = evaluateBasis(current);
      if (!evaluation.ok && fromCache) {
        fromCache = false;
        const fresh = await readFresh();
        if (!fresh) return { ok: false, errorCode: 'not_found', error: 'artifact_not_found', writeCommitted: false as const };
        evaluation = evaluateBasis(fresh);
      }
      if (!evaluation.ok) return evaluation.result;

      // V1's Home marker belongs to retained history, not replay authority or
      // the deciding caller's routing hint. Keep this validated CAS basis's index.
      const commit = (basis: Extract<typeof evaluation, { ok: true }>) => {
        const header = buildApprovalRequestArtifactHeaderV1(request, {
          legacyServerId: basis.existing.v === 1 ? normalizeArtifactServerId(basis.existingHeader.serverId) : null,
        });
        return basis.current.update({ header, body: JSON.stringify(request) });
      };

      let updated = await commit(evaluation);
      if (!updated.ok && fromCache && updated.errorCode === 'version_mismatch' && updated.writeCommitted === false) {
        const fresh = await readFresh();
        if (!fresh) return { ok: false, errorCode: 'not_found', error: 'artifact_not_found', writeCommitted: false as const };
        const freshEvaluation = evaluateBasis(fresh);
        if (!freshEvaluation.ok) return freshEvaluation.result;
        updated = await commit(freshEvaluation);
      }

      if (updated.ok) {
        rememberApprovalUpdateBasis(artifactId, updated.next);
        return { ok: true };
      }
      return updated;
    },
  };
  return store;
}
