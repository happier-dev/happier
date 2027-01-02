import type { ProfileCatalogSnapshotV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import type { CodingPromptBehaviorOverridesV1 } from '@happier-dev/protocol/prompts/codingPromptBehaviorV1';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import type { PromptStackEntryV1 } from '@happier-dev/protocol/prompts/library/promptStacksV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { homeInterruption } from '@/api/client/retryHomeOperation';
import { PromptStackPreparationError, type PromptStackScopeV1 } from '@happier-dev/protocol/prompts/library/resolvePromptStackSystemAppendBlocksV1';
import { migrateRetainedSessionWorkContextV1, prepareSessionBirthMemoryV1, readSessionMemoryEnabledV1, SessionDisabledInheritedEntryIdsV1Schema,
  SessionPromptStackV1Schema } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { Metadata } from '@/api/types';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { sameStoredCredentials, type StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken, readActiveAccountPromptStackSources,
  readAccountPromptStackSources,
  isActiveAccountSettingsSnapshotLifetimeCurrent,
  type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { readSessionProjectDesignPrompt, resolveSessionProjectPromptStack, throwSessionProjectPreparationPending,
  type SessionProjectPromptStackPreparation } from './sessionProjectPromptStack';
import { withCliPromptLibraryArtifactReader } from '@/agent/prompts/library/resolveCliPromptStackSystemAppendBlocks';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { logger } from '@/ui/logger';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';

const StoredSessionPromptStackV1Schema = createStoredReadSchema(SessionPromptStackV1Schema);
const StoredSessionDisabledInheritedEntryIdsV1Schema = createStoredReadSchema(SessionDisabledInheritedEntryIdsV1Schema);

/** An ordinary birth reads its lead's Memory Docs with the lead owner's own Home credentials. */
export function prepareSessionMemoryInheritance(input: Readonly<{
  metadata: Readonly<Record<string, unknown>> | null;
  credentials?: StoredCredentials;
  serverId?: string;
  signal?: AbortSignal;
}>) {
  return prepareSessionBirthMemoryV1({ ...input, readHeaders: refs => {
    if (!input.credentials) throw Object.assign(new Error('context_source_unavailable'), { code: 'context_source_unavailable' });
    return withCliPromptLibraryArtifactReader(async reader => {
      const scope = await reader.readScope();
      if (!scope) throw Object.assign(new Error('context_source_unavailable'), { code: 'context_source_unavailable' });
      const scopedRefs = refs.map(ref => ({ ...ref, serverId: ref.serverId ?? scope.serverId }));
      const distinctServerIds = [...new Set(scopedRefs.map(ref => ref.serverId))];
      const sameHomeByServerId = new Map(await Promise.all(
        distinctServerIds.map(async sid => [sid, await isServerProfileHomeIdentity(scope.serverId, sid)] as const),
      ));
      for (const ref of scopedRefs) {
        if (!sameHomeByServerId.get(ref.serverId)) throw new PromptStackPreparationError('unavailable', ref);
      }
      const artifacts = await reader.readArtifactHeaders(scopedRefs);
      return scopedRefs.map((ref, index) => ({ ref, artifact: artifacts[index] ?? null }));
    }, input);
  } });
}

/** The Session producer retains its original Account lifetime and supplies its legacy Settings basis. */
export type SessionPromptStackAccountContext = Readonly<{
  scopeKey: string | null;
  lifetimeToken: number;
  settings: Record<string, unknown> | null;
}>;

export type SessionPromptStackInput = Readonly<{
  credentials?: StoredCredentials;
  metadata: Metadata | Readonly<Record<string, unknown>> | null;
  sessionId?: string;
  machineId: string;
  directory?: string;
  serverId?: string;
  signal?: AbortSignal;
  /** Search admission refreshes attachment membership through the incumbent catalog loaders. */
  refreshCatalogs?: boolean;
  /** Preserve the caller's original Account admission across asynchronous preparation. */
  accountContext?: SessionPromptStackAccountContext;
  /** Finite admission may share one fresh Project inventory across its Sessions. */
  projectPreparation?: SessionProjectPromptStackPreparation;
  /** Already-admitted context; explicit [] withholds private Project inference. */
  projectEntries?: readonly PromptStackEntryV1[];
  admittedProjectKey?: string | null;
  readPendingBirthProjectPlacement?: import('@/workspaces/resolveSessionProjectKey').SessionProjectPromptStackInput['readPendingBirthProjectPlacement'];
  readPendingBirthCodingSources?(): import('@/daemon/agentRuntime/foregroundAdmissionContract').BirthPending['birth']['codingSources'];
  /** One Session uses the Design context it prepared at start. */
  projectDesignPrompt?: string | null;
  includeProjectDesign?: boolean;
  operationContext?: SavedSecretOperationContextV1;
}>;

export type PreparedSessionPromptStackInputs = Readonly<{
  credentials?: StoredCredentials;
  operationContext?: SavedSecretOperationContextV1;
  serverId: string;
  scope: PromptStackScopeV1 | null;
  settings: Record<string, unknown> | null;
  profileId: string | null;
  profileCatalog?: ProfileCatalogSnapshotV1;
  admittedPromptBehaviorOverrides?: CodingPromptBehaviorOverridesV1;
  accountEntries?: readonly PromptStackEntryV1[];
  profileEntries?: readonly PromptStackEntryV1[];
  sessionEntries: readonly PromptStackEntryV1[];
  projectEntries: readonly PromptStackEntryV1[];
  projectDesignPrompt?: string | null;
  workspaceRef?: WorkspaceRefV1 | null;
  memoryEnabled: boolean;
  createdAsBot: boolean;
  disabledInheritedEntryIds: readonly string[];
  accountSnapshot: ActiveAccountSettingsSnapshot | null;
  /** Recheck after document reads, including failed preparation, before publishing private facts. */
  assertCurrentAccount: () => void;
}>;

/** One input owner for coding preparation and fresh daemon document admission; selection stays in Protocol. */
export async function prepareSessionPromptStackInputs(input: SessionPromptStackInput): Promise<PreparedSessionPromptStackInputs> {
  input.signal?.throwIfAborted();
  const accountContext = input.accountContext ?? {
    scopeKey: input.credentials ? resolveAccountSettingsScopeKey(input.credentials) : null,
    lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
    settings: null,
  };
  const unavailable = (reason?: string, contextSource: 'account_lifetime' | 'account_prompt_inventory' | 'profile_prompt_inventory' = 'account_lifetime',
    failure?: unknown): never => {
    const snapshot = input.operationContext ? input.operationContext.readSnapshot() : getActiveAccountSettingsSnapshot();
    logger.infoFile('[prompts] Context source unavailable', {
      sessionId: input.sessionId, contextSource, reason: reason ?? 'scope-unavailable',
      accountSnapshotSource: snapshot?.source ?? 'absent',
      promptLibraryStatus: snapshot?.promptLibraryCatalog?.status ?? 'unobserved',
      profileCatalogStatus: snapshot?.profileCatalog?.status ?? 'unobserved',
    });
    const failureCause: SessionRuntimeIssueV1['failureCause'] = contextSource === 'account_prompt_inventory'
      && reason === 'encryption-material-unavailable'
      ? { phase: 'client_start', code: reason, failureReason: 'session_configuration_invalid', retryable: false }
      : undefined;
    const source = contextSource === 'profile_prompt_inventory' ? 'Profile prompt inventory'
      : contextSource === 'account_prompt_inventory' ? 'Account prompt inventory'
      : 'Account settings';
    const detail = reason === 'unreachable' ? 'could not be reached' : 'could not be read';
    throw Object.assign(new Error(`context_source_unavailable: ${source} ${detail}.`), {
      code: 'context_source_unavailable', status: 'preparation_pending', contextSource, ...(reason ? { reason } : {}),
      ...(failureCause ? { failureCause } : {}),
      ...homeInterruption(failure),
    });
  };
  const readCurrentAccount = (): ActiveAccountSettingsSnapshot | null => {
    input.signal?.throwIfAborted();
    if (!accountContext.scopeKey) return null;
    const current = input.operationContext ? input.operationContext.readSnapshot() : getActiveAccountSettingsSnapshot();
    if (!current || current.scopeKey !== accountContext.scopeKey
      // A captured operation without an explicit Account admission owns its own lifetime:
      // the daemon's active Settings may belong to another Account.
      || (!input.operationContext || input.accountContext)
        && !isActiveAccountSettingsSnapshotLifetimeCurrent({ scopeKey: accountContext.scopeKey, lifetimeToken: accountContext.lifetimeToken })
      || (input.credentials && resolveAccountSettingsScopeKey(input.credentials) !== accountContext.scopeKey)) {
      return unavailable();
    }
    return current;
  };
  const assertCurrentAccount = () => { readCurrentAccount(); };
  const assertOperationCurrent = async () => {
    assertCurrentAccount();
    if (input.operationContext && (!input.credentials
      || !sameStoredCredentials(input.operationContext.credentials, input.credentials)
      || !await input.operationContext.isCurrent())) return unavailable('scope-retired');
    assertCurrentAccount();
  };
  try {
    await assertOperationCurrent();
    const serverId = input.serverId ?? input.credentials?.requesterSessionCredentialScope?.serverId ?? configuration.activeServerId;
    const accountId = input.credentials ? readAccountIdFromToken(input.credentials.token) : null;
    const metadata = input.metadata;
    const admittedRecipe = readSessionCreationCorrespondence(metadata)?.recipe;
    const profileId = !admittedRecipe && typeof metadata?.profileId === 'string' ? metadata.profileId : null;
    const admittedPromptBehaviorOverrides = admittedRecipe ? admittedRecipe.codingPromptBehaviorOverrides ?? {} : undefined;
    const projectId: unknown = metadata ? Reflect.get(metadata, 'projectId') : undefined;
    const workspaceId: unknown = metadata ? Reflect.get(metadata, 'workspaceId') : undefined;
    const projectKey = typeof projectId === 'string' ? projectId.trim() : undefined;
    const scope: PromptStackScopeV1 | null = accountId ? {
      serverId, accountId, ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(projectKey ? { projectKey } : {}), ...(profileId ? { profileId } : {}),
    } : null;
    const projectInput = {
      metadata, signal: input.signal, machineId: input.machineId, directory: input.directory, serverId,
      operationContext: input.operationContext, admittedProjectKey: input.admittedProjectKey,
      readPendingBirthProjectPlacement: input.readPendingBirthProjectPlacement,
    };
    const projectResolutionPromise = input.projectEntries === undefined && input.credentials
      ? (input.projectPreparation
        ? input.projectPreparation.resolve({ metadata, machineId: input.machineId, directory: input.directory })
        : resolveSessionProjectPromptStack({
          credentials: input.credentials, ...projectInput,
        })).then(
          value => ({ ok: true as const, value }),
          error => ({ ok: false as const, error }),
        )
      : null;
    let currentAccount = readCurrentAccount();
    if (accountContext.scopeKey && currentAccount && input.credentials) {
      logger.infoFile('[prompts] Account prompt source demand', {
        sessionId: input.sessionId, capturedAccount: input.operationContext !== undefined,
        accountSnapshotSource: currentAccount.source,
        promptLibraryStatus: currentAccount.promptLibraryCatalog?.status ?? 'unobserved',
        profileCatalogStatus: currentAccount.profileCatalog?.status ?? 'unobserved',
      });
      const { prepareActivePromptLibraryRecord } = await import('@/settings/prompts/hydratePromptLibraryCatalog');
      // Import completion cannot admit a replacement Account lifetime.
      assertCurrentAccount();
      if (profileId && (input.refreshCatalogs || currentAccount.profileCatalog?.status !== 'ready')) {
        const { refreshActiveProfileCatalog } = await import('@/settings/profiles/hydrateProfileCatalog');
        assertCurrentAccount();
        await refreshActiveProfileCatalog({ credentials: input.credentials, signal: input.signal, operationContext: input.operationContext });
      }
      // Profile preparation can observe an Account wake that withdraws the
      // earlier prompt inventory. Demand its readiness at the consumption cut.
      await prepareActivePromptLibraryRecord({ credentials: input.credentials, scopeKey: accountContext.scopeKey,
        lifetimeToken: accountContext.lifetimeToken, key: 'coding', signal: input.signal, operationContext: input.operationContext,
        ...(input.refreshCatalogs && !input.operationContext ? { refresh: true } : {}) });
      await assertOperationCurrent();
      currentAccount = readCurrentAccount();
    }
    const settings = currentAccount?.settings ?? accountContext.settings;
    const work = migrateRetainedSessionWorkContextV1(metadata?.work);
    const sessionEntries = Array.isArray(work.promptStack) && work.promptStack.length > 0
      ? StoredSessionPromptStackV1Schema.parse(work.promptStack) : [];
    const disabledInheritedEntryIds = Array.isArray(work.disabledInheritedEntryIds) && work.disabledInheritedEntryIds.length > 0
      ? StoredSessionDisabledInheritedEntryIdsV1Schema.parse(work.disabledInheritedEntryIds) : [];
    const sourceSelection = { surface: 'coding' as const, profileId };
    let accountSources = accountContext.scopeKey ? input.operationContext && currentAccount
      ? readAccountPromptStackSources(currentAccount, sourceSelection) : readActiveAccountPromptStackSources({
      scopeKey: accountContext.scopeKey, lifetimeToken: accountContext.lifetimeToken, ...sourceSelection,
    }) : null;
    if (accountSources?.status === 'unavailable' && accountSources.reason === 'unreachable') {
      const profileCatalog = profileId ? currentAccount?.profileCatalog : undefined;
      const profileRefused = profileCatalog?.status === 'unavailable' && profileCatalog.reason !== 'unreachable';
      const admitted = profileRefused ? undefined : input.readPendingBirthCodingSources?.();
      if (admitted?.profileId === profileId) {
        accountSources = { status: 'ready', accountEntries: admitted.accountEntries, profileEntries: admitted.profileEntries };
      }
    }
    logger.infoFile('[prompts] Account prompt source readiness', {
      sessionId: input.sessionId, capturedAccount: input.operationContext !== undefined,
      accountSnapshotSource: currentAccount?.source ?? 'absent',
      promptLibraryStatus: currentAccount?.promptLibraryCatalog?.status ?? 'unobserved',
      profileCatalogStatus: currentAccount?.profileCatalog?.status ?? 'unobserved',
      selectionStatus: accountSources?.status ?? 'not_applicable',
      ...(accountSources?.status === 'unavailable' ? { reason: accountSources.reason } : {}),
    });
    if (accountSources?.status === 'unavailable') {
      const accountInventory = currentAccount ? readAccountPromptStackSources(currentAccount, { surface: 'coding' }) : null;
      return unavailable(accountSources.reason, accountInventory?.status === 'ready' ? 'profile_prompt_inventory' : 'account_prompt_inventory', accountSources);
    }
    if (!input.credentials && input.admittedProjectKey !== null
      && (input.admittedProjectKey !== undefined || workspaceId !== undefined || projectId !== undefined)) {
      return throwSessionProjectPreparationPending('project_association_unavailable');
    }
    let projectResolution = null;
    if (projectResolutionPromise) {
      const settledProject = await projectResolutionPromise;
      if (!settledProject.ok) throw settledProject.error;
      projectResolution = settledProject.value;
    }
    const projectEntries: readonly PromptStackEntryV1[] = input.projectEntries ?? projectResolution?.entries ?? [];
    const workspaceRef = projectResolution?.workspaceRef ?? null;
    const projectDesignPrompt = input.includeProjectDesign && input.projectDesignPrompt === undefined
      ? input.credentials && projectResolution?.designSystem
        ? await readSessionProjectDesignPrompt({ ...projectInput, credentials: input.credentials,
          designSystem: projectResolution.designSystem, designBreakpoints: projectResolution.designBreakpoints })
        : null
      : input.projectDesignPrompt;
    await assertOperationCurrent();
    return {
      credentials: input.credentials, operationContext: input.operationContext, serverId, scope, settings, profileId,
      ...(admittedPromptBehaviorOverrides !== undefined ? { admittedPromptBehaviorOverrides } : {}),
      ...(admittedPromptBehaviorOverrides === undefined && currentAccount?.profileCatalog ? { profileCatalog: currentAccount.profileCatalog } : {}),
      ...(accountSources?.status === 'ready' ? { accountEntries: accountSources.accountEntries, profileEntries: accountSources.profileEntries } : {}),
      sessionEntries, projectEntries, ...(workspaceRef ? { workspaceRef } : {}),
      ...(projectDesignPrompt === undefined ? {} : { projectDesignPrompt }), memoryEnabled: readSessionMemoryEnabledV1(metadata),
      createdAsBot: metadata?.createdAsBot === true, disabledInheritedEntryIds, accountSnapshot: currentAccount, assertCurrentAccount,
    };
  } catch (error) {
    await assertOperationCurrent();
    throw error;
  }
}
