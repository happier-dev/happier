import { isDeepStrictEqual } from 'node:util';
import { isSessionHappierToolsEnabled } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import { SKILL_READ_ACTION_ID_V1 } from '@happier-dev/protocol/prompts/library/skills/skillActionIdsV1';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import { hasSessionTitleInMetadata } from '@happier-dev/protocol/sessions/metadata/sessionTitle';
import { AgentSessionStartupInstructionsV1Schema } from '@happier-dev/protocol/runtime/agentSessionStartupInstructionsV1';
import type { AgentSessionStartupInstructionsV1, SessionRolePromptContextV1, CodingPromptBehaviorV1 } from '@happier-dev/protocol';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { HostSessionRuntimeRunOptions } from '@/agent/runtime/session/loop/runHostSessionRuntime';
import type { DaemonAgentRuntimeTurnContributionsBridge } from '@/agent/runtime/session/process/agentRuntimeDaemonTurnContributionsBridge';
import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { resolveAgentToolsDelivery } from '@/agent/tools/happierTools/runtime/resolveAgentToolsDelivery';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { renderSkillIndexV1, renderSkillReadGuidanceV1 } from '@happier-dev/protocol/prompts/library/skills/skillIndexV1';
import { readReadOnlySkillContentV1 } from '@happier-dev/protocol/prompts/library/promptBundleSchemas';
import type { SkillLibraryItemV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import type { SessionSkillPlanV1 } from '@happier-dev/protocol/prompts/library/skills/resolveSessionSkillPlanV1';
import { resolveCliFeatureDecision } from '@/features/featureDecisionService';
import { resolvePluginPromptAssetBlocks, resolvePluginToolPromptContributions, resolvePluginToolPromptContributionsThroughRuntimeRegistry } from '@/plugins/runtime/hooks/execution/dispatchAgentTurnHooks';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { readSessionChannelAnswerInstruction } from '@/settings/profiles/sessionApprovalConsentsCatalog';
import { resolveEffectiveCodingPromptPlan } from './resolveEffectiveCodingPrompt';
import { resolveSessionProjectComputeGuidance } from './resolveProjectComputeGuidance';
import { prepareSessionPromptStackInputs } from './sessionPromptStack';
import { classifySessionProjectPreparationRefusal, throwSessionProjectPreparationPending,
  type SessionProjectPreparationReason } from './sessionProjectPromptStack';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken, isActiveAccountSettingsSnapshotLifetimeCurrent, readAccountProfilePromptStackSources } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { homeInterruption } from '@/api/client/retryHomeOperation';
import { PromptStackPreparationError, type PromptStackAdmittedEntryV1 } from '@happier-dev/protocol/prompts/library/resolvePromptStackSystemAppendBlocksV1';
import { createPromptCompositionScope, type PromptPlanComposition } from '../promptComposition';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { configuration } from '@/configuration';
import { SESSION_CAPABILITY_NOTICE_SIDECAR_KEY, SessionCapabilityNoticeV1Schema } from '@happier-dev/protocol/sessions/messages/sessionCapabilityNoticeV1';
import { logger } from '@/ui/logger';
import { isSessionAgentChangeTitleToolAvailable, isSessionAgentToolAvailable } from '@/agent/tools/happierTools/resolveSessionNativeToolBridge';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { readHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { isSessionAccountWithheld } from '@/agent/runtime/lifecycle/withheldSessionAccount';

type PromptPreparationAccountSnapshot = ReturnType<typeof getActiveAccountSettingsSnapshot>;

type PromptPreparationAccountChange = 'account-snapshot-unavailable' | 'account-scope-changed'
  | 'account-availability-changed' | 'account-settings-changed' | 'account-keys-changed' | 'account-profile-changed';
export type SessionPromptPlanWithdrawalReason = 'plan-unprepared' | 'account-lifetime-changed'
  | `active-${PromptPreparationAccountChange}` | `captured-${PromptPreparationAccountChange}`
  | 'prepared-settings-changed' | 'profile-selection-changed';

function readPromptPreparationSettingsBasis(settings: Record<string, unknown> | null | undefined,
  profileId: string | null, behavior: CodingPromptBehaviorV1) {
  // These preferences feed the coding composer and its selected Profile. UI,
  // Voice and creation-only defaults cannot withdraw an existing Session's plan.
  const enabledById = settings?.profileEnabledById;
  return {
    codingPromptBehaviorV1: settings?.codingPromptBehaviorV1,
    // Actions policy contributes title and opted-in compaction guidance. Other
    // Actions (including their approval policy) remain live at their own owner.
    sessionTitleToolAvailable: isSessionAgentChangeTitleToolAvailable({
      accountSettings: settings ?? {}, codingPromptBehavior: behavior,
    }),
    sessionCompactionToolAvailable: behavior.sessionCompactionNudge && isSessionAgentToolAvailable({
      accountSettings: settings ?? {}, codingPromptBehavior: behavior, toolName: 'session_compact',
    }),
    // Plan-step guidance names the Happier checklist only while its tool is available.
    sessionTasksToolAvailable: isSessionAgentToolAvailable({
      accountSettings: settings ?? {}, codingPromptBehavior: behavior, toolName: 'session_tasks_set',
    }),
    profiles: profileId ? settings?.profiles : undefined,
    profileEnabled: profileId && enabledById && typeof enabledById === 'object'
      ? Reflect.get(enabledById, profileId) : undefined,
  };
}

/** Equal Settings cannot derive a different basis, so availability is not re-evaluated. */
function isPromptPreparationSettingsBasisCurrent(prepared: Record<string, unknown> | null | undefined,
  current: Record<string, unknown> | null | undefined, profileId: string | null, behavior: CodingPromptBehaviorV1) {
  return isDeepStrictEqual(prepared, current) || isDeepStrictEqual(readPromptPreparationSettingsBasis(prepared, profileId, behavior),
    readPromptPreparationSettingsBasis(current, profileId, behavior));
}

function readPromptPreparationProfileBasis(snapshot: NonNullable<PromptPreparationAccountSnapshot>, profileId: string | null) {
  if (!profileId) return null;
  const catalog = snapshot.profileCatalog;
  return {
    sources: readAccountProfilePromptStackSources(snapshot, { profileId }),
    catalog: catalog?.status === 'ready' ? {
      status: catalog.status, authority: catalog.authority, source: catalog.source,
      controlPhase: catalog.control?.record.phase ?? null,
      // The canonical source reader chooses native rows only after activation.
      // Another Profile's row and the census revision cannot change this layer.
      selectedRows: catalog.authority === 'active' || catalog.source === 'destination'
        ? catalog.records.filter(({ record }) => record.id === profileId) : [],
    } : catalog,
  };
}

function readPromptPreparationAccountChange(prepared: PromptPreparationAccountSnapshot,
  current: PromptPreparationAccountSnapshot, profileId: string | null,
  behavior: CodingPromptBehaviorV1): PromptPreparationAccountChange | null {
  if (prepared === current) return null;
  if (!prepared || !current) return 'account-snapshot-unavailable';
  if (prepared.scopeKey !== current.scopeKey) return 'account-scope-changed';
  // First network confirmation of equal Settings is hydration, not retirement.
  // Losing previously admitted availability still withdraws the plan.
  if (prepared.source !== 'none' && current.source === 'none') return 'account-availability-changed';
  if (!isPromptPreparationSettingsBasisCurrent(prepared.settings, current.settings, profileId, behavior)) return 'account-settings-changed';
  if (!isDeepStrictEqual(prepared.settingsSecretsReadKeys, current.settingsSecretsReadKeys)) return 'account-keys-changed';
  if (!isDeepStrictEqual(readPromptPreparationProfileBasis(prepared, profileId),
    readPromptPreparationProfileBasis(current, profileId))) return 'account-profile-changed';
  // Prompt rows are retained for this dispatch. Independent catalog hydration
  // and source/history bookkeeping do not change its prompt authority facts.
  return null;
}

type SessionPromptPlanResolveArgs = Readonly<{
  baseOverride?: string | null;
  excludePluginIds?: readonly string[];
  /** Allows independent prompt-stack/role/project sources to overlap with concurrent Agent composition. */
  excludePluginIdsPromise?: Promise<readonly string[] | undefined>;
  signal?: AbortSignal;
}>;
export type SessionPromptPlanWithAdmittedInventory = Readonly<{
  text: string;
  admittedEntries: readonly PromptStackAdmittedEntryV1[];
}>;
export type SessionPromptPlanResolver = {
  (args: SessionPromptPlanResolveArgs & Readonly<{ includeAdmittedInventory: true }>): Promise<SessionPromptPlanWithAdmittedInventory>;
  (args?: SessionPromptPlanResolveArgs): Promise<string>;
} & Readonly<{
  /** Refuses a withdrawn plan independently of whether its instruction text is empty. */
  assertPreparedPlanCurrent?: () => void;
  /** True when the resolver accepts `excludePluginIdsPromise` so independent sources overlap with composition. */
  supportsDeferredExcludePluginIds?: true;
  /** Current full-plan identity, retained by this producer across native runtime replacement. */
  readStartupInstructions?: () => AgentSessionStartupInstructionsV1 | null;
  /** Policy from the same current prepared plan, unavailable after a failed preparation. */
  readCodingPromptBehavior?: () => CodingPromptBehaviorV1 | null;
  readComposition?: () => PromptPlanComposition | null;
}>;

/** One full-plan producer for native startup and immediately-before-dispatch revisions. */
export function createSessionPromptPlanResolver(params: Readonly<{
  opts: HostSessionRuntimeRunOptions;
  session: Pick<ApiSessionClient, 'sessionId' | 'getMetadataSnapshot' | 'enqueueSessionEventCommitted'>
    & Partial<Pick<ApiSessionClient, 'getProjectKey' | 'getServerFeaturesSnapshot'>>;
  readPendingBirthProjectPlacement?: import('@/workspaces/resolveSessionProjectKey').SessionProjectPromptStackInput['readPendingBirthProjectPlacement'];
  readPendingBirthCodingSources?: import('./sessionPromptStack').SessionPromptStackInput['readPendingBirthCodingSources'];
  agentId: string;
  /** The Session's own Agent facts; absent → the current catalog. */
  agentCatalog?: Parameters<typeof resolveAgentToolsDelivery>[1];
  machineId: string;
  directory: string;
  serverId?: string;
  memoryRecallGuidanceEnabled: boolean;
  codeMode?: Parameters<typeof resolveEffectiveCodingPromptPlan>[0]['codeMode'];
  readNativeSessionId: () => string | null;
  readSessionSkills?: () => Readonly<{ plan: SessionSkillPlanV1; indexItems: readonly SkillLibraryItemV1[] }> | null;
  resolveRoleContext?: (signal?: AbortSignal) => Promise<SessionRolePromptContextV1 | null>;
  daemonBridge?: DaemonAgentRuntimeTurnContributionsBridge;
  /** A Runner has its own Session sign-in and no Account. */
  accountWithheld?: boolean;
  /** The plugin runtime of a Session host that has no daemon. */
  pluginRuntimeRegistry?: PluginRuntimeRegistryLease['registry'];
  /** Captures fresh material from the same admitted Home/Account for one preparation. */
  readOperationContext?: () => SavedSecretOperationContextV1 | undefined;
}>): SessionPromptPlanResolver {
  const toolDelivery = resolveAgentToolsDelivery(params.agentId, params.agentCatalog === undefined
    ? readAgentCatalogSnapshot({ agentId: params.agentId })
    : params.agentCatalog);
  let resolvedText: string | null = null;
  let projectDesignPrompt: string | null | undefined;
  let optionalLibraryUnavailable = false;
  let optionalProjectUnavailable = false;
  let revision = params.opts.agentSessionStartupInstructionsV1?.revision ?? 1;
  let startupInstructions: AgentSessionStartupInstructionsV1 | null = null;
  const compositionScope = createPromptCompositionScope();
  let composition: PromptPlanComposition | null = null;
  // Title presence the plan was first prepared with for one native conversation.
  // Initial naming is a one-shot instruction scoped to the conversation start:
  // the Agent fulfilling it is not a plan revision, which would reopen the
  // native runtime to redeliver startup instructions. A new conversation
  // (null → id adopts the startup one) takes the current title presence.
  let titleBasis: Readonly<{ conversationId: string | null; titled: boolean }> | null = null;
  const readPlanTitleBasis = (metadata: ReturnType<typeof params.session.getMetadataSnapshot>): boolean => {
    const conversationId = params.readNativeSessionId();
    if (!titleBasis || (titleBasis.conversationId !== null && conversationId !== titleBasis.conversationId)) {
      titleBasis = { conversationId, titled: hasSessionTitleInMetadata(metadata) };
    } else if (titleBasis.conversationId === null && conversationId !== null) {
      titleBasis = { conversationId, titled: titleBasis.titled };
    }
    return titleBasis.titled;
  };
  let preparedBehavior: Readonly<{ accountSnapshot: ReturnType<typeof getActiveAccountSettingsSnapshot>; settings: Record<string, unknown> | null;
    profileId: string | null; followsProfileSelection: boolean; behavior: CodingPromptBehaviorV1; operationContext?: SavedSecretOperationContextV1;
    activeAccountSnapshot: ReturnType<typeof getActiveAccountSettingsSnapshot> }> | null = null;
  const accountScopeKey = params.opts.accountSettingsContext?.scopeKey;
  const accountLifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  const accountContext = {
    scopeKey: accountScopeKey ?? null, lifetimeToken: accountLifetimeToken,
  };
  const serverId = params.serverId ?? params.opts.credentials?.requesterSessionCredentialScope?.serverId ?? configuration.activeServerId;
  async function resolve(args: SessionPromptPlanResolveArgs & Readonly<{ includeAdmittedInventory: true }>): Promise<SessionPromptPlanWithAdmittedInventory>;
  async function resolve(args?: SessionPromptPlanResolveArgs): Promise<string>;
  async function resolve({ baseOverride, excludePluginIds, excludePluginIdsPromise, includeAdmittedInventory, signal = new AbortController().signal }:
    SessionPromptPlanResolveArgs & Readonly<{ includeAdmittedInventory?: boolean }> = {}): Promise<string | SessionPromptPlanWithAdmittedInventory> {
    preparedBehavior = null;
    composition = null;
    signal.throwIfAborted();
    const operationContext = params.readOperationContext?.();
    const activeAccountSnapshot = getActiveAccountSettingsSnapshot();
    const executionRunsFeatureEnabled = resolveCliFeatureDecision({
      featureId: 'execution.runs',
    }).state === 'enabled';
    const featureIds = executionRunsFeatureEnabled ? ['execution.runs'] : [];
    const scope = {
      sessionId: params.session.sessionId, machineId: params.machineId,
      featureIds, ...(excludePluginIds ? { excludePluginIds } : {}), signal,
    };
    let optionalPromptAssetsUnavailable = false;
    // Plugin augmentation and Account/Project source admission have independent
    // transports. Join them before composition, retaining the final Account
    // fences rather than serializing these reads or reusing an older plan.
    const sessionMetadata = params.session.getMetadataSnapshot();
    // Without an Account there is no Project to read, whatever the Session's metadata names.
    const accountWithheld = params.accountWithheld === true || isSessionAccountWithheld();
    const admittedProjectKey = accountWithheld ? null : params.session.getProjectKey?.();
    const protectedProjectRead = params.opts.accountSettingsContext?.sessionHostLaunchOnly === true
      && params.opts.credentials.requesterSessionCredentialScope?.requesterSession?.sessionId === scope.sessionId;
    const shouldResolveComputeGuidance = admittedProjectKey !== null
      && toolDelivery !== 'unsupported' && isSessionHappierToolsEnabled(sessionMetadata);
    const requesterPlacement = readHostedSessionScope()?.protectedRequesterLaunch?.projection;
    const protectedPlacement = requesterPlacement?.sessionId === scope.sessionId ? requesterPlacement : undefined;
    // A Session without its person's sign-in reads their prompts from the start that brought them.
    const readsAdmittedPromptSources = protectedProjectRead || isSessionAccountWithheld();
    const admittedPromptSources = readsAdmittedPromptSources
      ? params.daemonBridge?.readAdmittedFacts?.({
          kind: 'session_prompt_sources', includeProject: admittedProjectKey !== null,
        }, signal)
      : undefined;
    const admittedProjectPrompt = protectedProjectRead && admittedProjectKey !== null
      // The combined RPC's transport failure belongs to the prompt-library preparation below.
      // Only a Project refusal carried in a successful response uses the Project policy.
      ? Promise.resolve(admittedPromptSources).then(facts => {
          const omit = (code: SessionProjectPreparationReason | typeof REQUESTER_ADMITTED_FACTS_UNAVAILABLE) => {
            logger.warnLocalFile('[PROMPT] Protected Project prompt unavailable', { code });
            return null;
          };
          try {
            signal.throwIfAborted();
            const project = facts?.kind === 'session_prompt_sources' ? facts.project : null;
            if (!project) return omit(REQUESTER_ADMITTED_FACTS_UNAVAILABLE);
            if (!project.ok) throw new PluginError(project.error);
            return project;
          } catch (error) {
            signal.throwIfAborted();
            if (!(error instanceof Error) || !('code' in error)) throw error;
            if ('retryable' in error && error.retryable === true) {
              return throwSessionProjectPreparationPending('project_source_unavailable', true, error);
            }
            if (error.code === REQUESTER_ADMITTED_FACTS_UNAVAILABLE) return omit(error.code);
            const refusal = classifySessionProjectPreparationRefusal(error.code);
            if (!refusal) throw error;
            if (refusal.requirement === 'required') return throwSessionProjectPreparationPending(refusal.reason);
            return omit(refusal.reason);
          }
        }, () => null)
      : undefined;
    // The daemon renders the Account, Profile and Session attachments with its requester's own key.
    const checkedAdmittedPromptSources = readsAdmittedPromptSources
      ? (async () => {
          try {
            const facts = await admittedPromptSources;
            signal.throwIfAborted();
            if (facts?.kind !== 'session_prompt_sources') return null;
            if (facts.sources?.status === 'refused') throw new PromptStackPreparationError(facts.sources.reason);
            return { sources: facts.sources, codingPromptBehaviorV1: facts.codingPromptBehaviorV1 };
          } catch (error) {
            signal.throwIfAborted();
            if (error instanceof PromptStackPreparationError) throw error;
            if (!(error instanceof Error) || !('code' in error)) throw error;
            if ('retryable' in error && error.retryable === true) {
              throw Object.assign(new PromptStackPreparationError('unavailable'), homeInterruption(error));
            }
            if (error.code !== REQUESTER_ADMITTED_FACTS_UNAVAILABLE) throw error;
            logger.warnLocalFile('[PROMPT] Protected prompt library sources unavailable', { code: error.code });
            return null;
          }
        })()
      : undefined;
    const earlyComputeGuidancePromise = shouldResolveComputeGuidance && (protectedProjectRead || protectedPlacement)
      ? resolveSessionProjectComputeGuidance({
          directory: params.directory, serverId, machineId: params.machineId, signal,
          workspaceId: protectedPlacement?.launchPlacement?.workspaceId,
          async readAdmittedWorkerPreferences(readSignal) {
            try {
              const facts = await params.daemonBridge?.readAdmittedFacts?.({ kind: 'workspace_worker_preferences' }, readSignal);
              if (facts?.kind === 'workspace_worker_preferences') {
                const { enabled, allowAdHoc, destinationLabel } = facts;
                return { enabled, allowAdHoc, ...(destinationLabel ? { destinationLabel } : {}) };
              }
              if (!readSignal?.aborted) logger.warnLocalFile('[PROMPT] Protected workspace worker preferences unavailable');
            } catch {
              if (!readSignal?.aborted) logger.warnLocalFile('[PROMPT] Protected workspace worker preferences unavailable');
            }
            return null;
          },
        })
      : null;
    const roleContextPreparation = (() => {
      try { return Promise.resolve(params.resolveRoleContext?.(signal)); }
      catch (error) { return Promise.reject(error); }
    })();
    const [promptPreparation, stackPreparation, projectPreparation, roleContext, librarySourcesPreparation, answerInstruction] = await Promise.allSettled([
      (async () => {
        const resolvedExcludePluginIds = excludePluginIdsPromise ? await excludePluginIdsPromise : excludePluginIds;
        signal.throwIfAborted();
        const promptScope = {
          ...scope,
          ...(resolvedExcludePluginIds?.length ? { excludePluginIds: resolvedExcludePluginIds } : {}),
        };
        if (params.daemonBridge) return await params.daemonBridge.resolvePrompt(promptScope);
        const registry = params.pluginRuntimeRegistry;
        const assetScope = { ...promptScope, agentId: params.agentId,
          onOptionalUnavailable: () => { optionalPromptAssetsUnavailable = true; } };
        const promptAssetBlocks = await (registry ? registry.resolvePromptAssetBlocks(assetScope)
          : resolvePluginPromptAssetBlocks(assetScope));
        const toolScope = resolvedExcludePluginIds?.length ? { excludePluginIds: resolvedExcludePluginIds } : undefined;
        return { promptAssetBlocks, optionalPromptAssetsUnavailable,
          toolPromptContributions: await (registry ? resolvePluginToolPromptContributionsThroughRuntimeRegistry(registry, toolScope)
            : resolvePluginToolPromptContributions(toolScope)) };
      })(),
      (async () => {
        const prepared = await prepareSessionPromptStackInputs({
          credentials: accountWithheld ? undefined : params.opts.credentials, metadata: sessionMetadata, sessionId: params.session.sessionId,
          machineId: params.machineId, directory: params.directory, signal, serverId,
          operationContext, admittedProjectKey, readPendingBirthProjectPlacement: params.readPendingBirthProjectPlacement,
          readPendingBirthCodingSources: params.readPendingBirthCodingSources,
          ...(protectedProjectRead || accountWithheld ? { projectEntries: [] } : { includeProjectDesign: true, projectDesignPrompt }),
          accountContext: { ...accountContext, settings: params.opts.accountSettingsContext?.settings ?? null },
        });
        const computeGuidance = !shouldResolveComputeGuidance
          ? null
          : earlyComputeGuidancePromise
            ? await earlyComputeGuidancePromise
            : await resolveSessionProjectComputeGuidance({
                directory: params.directory,
                serverId,
                machineId: params.machineId,
                workspaceRef: prepared.workspaceRef,
                credentials: params.opts.credentials,
                operationContext,
                signal,
              }).catch(() => null);
        return { prepared, computeGuidance };
      })(),
      admittedProjectPrompt,
      roleContextPreparation,
      checkedAdmittedPromptSources,
      readSessionChannelAnswerInstruction(sessionMetadata, params.session.sessionId, accountWithheld ? undefined : operationContext?.credentials ?? params.opts.credentials,
        signal, operationContext?.serverHttpBaseUrl),
    ]);
    // Do not leave an independent source read running after a failed IPC reply.
    if (promptPreparation.status === 'rejected') throw promptPreparation.reason;
    if (stackPreparation.status === 'rejected') throw stackPreparation.reason;
    if (projectPreparation.status === 'rejected') throw projectPreparation.reason;
    if (roleContext.status === 'rejected') throw roleContext.reason;
    if (librarySourcesPreparation.status === 'rejected') throw librarySourcesPreparation.reason;
    if (answerInstruction.status === 'rejected') throw answerInstruction.reason;
    const projectPrompt = projectPreparation.value;
    const admittedSources = librarySourcesPreparation.value;
    const librarySources = admittedSources ? admittedSources.sources : admittedSources;
    const broughtBehavior = admittedSources?.codingPromptBehaviorV1;
    const promptContributions = promptPreparation.value;
    const { prepared: preparedStack, computeGuidance: projectComputeGuidance } = stackPreparation.value;
    const { accountSnapshot: currentAccount, assertCurrentAccount, workspaceRef: _workspaceRef, ...stackInputs } = preparedStack;
    const { settings, profileId } = stackInputs;
    const skills = params.readSessionSkills?.();
    // The Session's tool server adds skills_read to its default tools (resolveSessionMcpRequiredDirectActionIds).
    const skillReadAvailable = toolDelivery !== 'unsupported' && isSessionAgentToolAvailable({
      accountSettings: settings ?? {}, profileId, toolName: 'skills_read',
      happierToolsEnabled: isSessionHappierToolsEnabled(sessionMetadata), requiredDirectActionIds: [SKILL_READ_ACTION_ID_V1],
    });
    const skillReadCall = toolDelivery === 'native_mcp' ? 'skills_read' : 'action_execute';
    const skillIndex = !skillReadAvailable ? '' : skills?.plan.plan === 'index'
      ? renderSkillIndexV1(skills.indexItems, params.session.sessionId, skillReadCall)
      : skills?.plan.items.some(item => item.state === 'delivered')
        ? renderSkillReadGuidanceV1(params.session.sessionId, skillReadCall) : '';
    // Built-in guidance must not depend on an Agent guessing a native path or
    // asking the person to approve a shell read. Inherited skills stay on demand;
    // the existing plan reason identifies an explicit Session selection.
    const builtInSkillInstructions = skills?.plan.items.flatMap(item => {
      if (item.state !== 'delivered' || item.reason !== 'session_added') return [];
      const content = readReadOnlySkillContentV1(item.skillId);
      return content && !content.frontmatter.disableModelInvocation ? [content.skillMd] : [];
    }).join('\n\n') ?? '';
    const skillPromptBlocks = [
      ...(skillIndex ? [{ id: 'skills.index', scope: 'user_prompt' as const, text: skillIndex }] : []),
      ...(builtInSkillInstructions ? [{ id: 'skills.built_in', scope: 'user_prompt' as const,
        text: `The following Happier built-in skill instructions are already loaded. Use them directly; no SKILL.md file read is needed.\n\n${builtInSkillInstructions}` }] : []),
    ];
    const homeFeatures = params.session.getServerFeaturesSnapshot?.();
    const plan = await resolveEffectiveCodingPromptPlan({
      ...stackInputs,
      ...(broughtBehavior ? { settings: { ...settings, codingPromptBehaviorV1: broughtBehavior } } : {}),
      ...(projectPrompt ? { admittedProjectBlocks: projectPrompt.blocks, projectDesignPrompt: projectPrompt.designPrompt } : {}),
      // Already rendered in order; Protocol returns admitted blocks unchanged when no layer has entries.
      ...(librarySources ? { accountEntries: [], profileEntries: [], sessionEntries: [], admittedProjectBlocks: [
        ...librarySources.inheritedBlocks, ...projectPrompt?.blocks ?? [], ...librarySources.sessionBlocks,
      ] } : {}),
      sessionMetadata,
      answerConsentInstruction: answerInstruction.value,
      sessionTitled: readPlanTitleBasis(sessionMetadata),
      compositionScope,
      signal,
      baseOverride,
      roleContext: roleContext.value,
      startupInstructions: params.opts.agentSessionStartupInstructionsV1,
      sessionReactionsEnabled: homeFeatures?.status === 'ready'
        && readServerEnabledBit(homeFeatures.features, 'sessions.reactions') === true,
      agentId: params.agentId,
      toolDelivery,
      codeMode: params.codeMode,
      toolDeliverySessionId: toolDelivery === 'shell_bridge'
        ? params.session.sessionId : params.readNativeSessionId(),
      toolDeliveryDirectory: params.directory,
      projectComputeGuidance,
      memoryMachineId: params.machineId,
      memoryRecallGuidanceEnabled: params.memoryRecallGuidanceEnabled,
      toolPromptContributions: promptContributions.toolPromptContributions,
      promptAssetBlocks: [...promptContributions.promptAssetBlocks, ...skillPromptBlocks],
    }).catch(async (error: unknown) => {
      signal.throwIfAborted();
      // Failed preparation can carry private admission facts from the retired Account.
      assertCurrentAccount();
      if (operationContext && !await operationContext.isCurrent()) {
        throw Object.assign(new Error('context_source_unavailable'), { code: 'context_source_unavailable', reason: 'scope-retired' });
      }
      throw error;
    });
    signal.throwIfAborted();
    // A document response may outlive the Account admission that requested it.
    assertCurrentAccount();
    if (operationContext && !await operationContext.isCurrent()) {
      throw Object.assign(new Error('context_source_unavailable'), { code: 'context_source_unavailable', reason: 'scope-retired' });
    }
    const unavailable = promptContributions.optionalPromptAssetsUnavailable === true
      || plan.admittedEntries.some(entry => entry.outcome === 'unavailable' && entry.reason === 'not_found')
      || librarySources === null || librarySources?.incomplete === true;
    const projectUnavailable = projectPrompt === null;
    const libraryNotice = unavailable && !optionalLibraryUnavailable;
    const projectNotice = projectUnavailable && !optionalProjectUnavailable;
    if (libraryNotice || projectNotice) {
      const notice = SessionCapabilityNoticeV1Schema.parse({ v: 1, items: [
        ...(libraryNotice ? [{ kind: 'prompt_library', name: 'Prompt library', code: 'prompt_library_unavailable' }] : []),
        ...(projectNotice ? [{ kind: 'prompt_library', name: 'Project prompt', code: 'project_prompt_unavailable' }] : []),
      ] });
      // Optional context preparation needs durable notice admission, not its Home ACK.
      await params.session.enqueueSessionEventCommitted({ type: 'message',
        message: [
          ...(libraryNotice ? ['Prompt library unavailable. Continuing without optional prompts.'] : []),
          ...(projectNotice ? ['Project prompt unavailable. Continuing without Project instructions.'] : []),
        ].join(' '),
        [SESSION_CAPABILITY_NOTICE_SIDECAR_KEY]: notice,
      }, undefined, { awaitDelivery: false }).catch(() => logger.warn('[prompts] Session capability notice could not be committed'));
      signal.throwIfAborted();
      assertCurrentAccount();
      if (operationContext && !await operationContext.isCurrent()) {
        throw Object.assign(new Error('context_source_unavailable'), { code: 'context_source_unavailable', reason: 'scope-retired' });
      }
    }
    optionalLibraryUnavailable = unavailable;
    optionalProjectUnavailable = projectUnavailable;
    const text = plan.text.trim().normalize('NFC');
    preparedBehavior = { accountSnapshot: currentAccount, settings, profileId, behavior: plan.codingPromptBehavior, operationContext,
      followsProfileSelection: stackInputs.admittedPromptBehaviorOverrides === undefined,
      activeAccountSnapshot: operationContext ? activeAccountSnapshot : getActiveAccountSettingsSnapshot() };
    assertPreparedPlanCurrent();
    if (projectDesignPrompt === undefined) projectDesignPrompt = stackInputs.projectDesignPrompt;
    // Keep the confirmed authority basis after accepting initial hydration, so
    // a later loss of availability still withdraws this admitted preparation.
    preparedBehavior = { ...preparedBehavior, activeAccountSnapshot: getActiveAccountSettingsSnapshot() };
    composition = plan.composition;
    if (text !== resolvedText) {
      if (resolvedText !== null) revision += 1;
      startupInstructions = text ? AgentSessionStartupInstructionsV1Schema.parse({
        v: 1, id: 'happier.coding_session_plan', revision, instructions: text,
      }) : null;
      resolvedText = text;
    }
    return includeAdmittedInventory ? { text, admittedEntries: plan.admittedEntries } : text;
  }
  const readPreparedPlanWithdrawalReason = (): SessionPromptPlanWithdrawalReason | null => {
    if (!preparedBehavior) return 'plan-unprepared';
    const activeAccount = getActiveAccountSettingsSnapshot();
    const capturedAccount = preparedBehavior.operationContext?.readSnapshot();
    if (accountScopeKey) {
      if (getActiveAccountSettingsSnapshotLifetimeToken() !== accountLifetimeToken) return 'account-lifetime-changed';
      const activeChange = readPromptPreparationAccountChange(preparedBehavior.activeAccountSnapshot, activeAccount,
        preparedBehavior.profileId, preparedBehavior.behavior);
      if (activeChange) return `active-${activeChange}`;
      const capturedChange = readPromptPreparationAccountChange(preparedBehavior.accountSnapshot,
        preparedBehavior.operationContext ? capturedAccount ?? null : activeAccount, preparedBehavior.profileId, preparedBehavior.behavior);
      if (capturedChange) return `captured-${capturedChange}`;
    }
    const currentSettings = preparedBehavior.operationContext ? capturedAccount?.settings
      : accountScopeKey ? activeAccount?.settings : params.opts.accountSettingsContext?.settings ?? null;
    if (!isPromptPreparationSettingsBasisCurrent(preparedBehavior.settings, currentSettings, preparedBehavior.profileId, preparedBehavior.behavior)) return 'prepared-settings-changed';
    if (preparedBehavior.followsProfileSelection
      && preparedBehavior.profileId !== (params.session.getMetadataSnapshot()?.profileId ?? null)) return 'profile-selection-changed';
    return null;
  };
  const isPreparedPlanCurrent = () => readPreparedPlanWithdrawalReason() === null;
  const assertPreparedPlanCurrent = () => {
    const reason = readPreparedPlanWithdrawalReason();
    if (reason) {
      logger.infoFile('[prompts] Prepared coding plan withdrawn', { reason });
      throw Object.assign(new Error('context_source_unavailable'), {
        code: 'context_source_unavailable', status: 'preparation_pending', reason,
      });
    }
  };
  return Object.assign(resolve, { assertPreparedPlanCurrent, supportsDeferredExcludePluginIds: true as const, readStartupInstructions: () => isPreparedPlanCurrent()
      && (!accountScopeKey || isActiveAccountSettingsSnapshotLifetimeCurrent({ scopeKey: accountScopeKey, lifetimeToken: accountLifetimeToken }))
      ? startupInstructions : null,
    readCodingPromptBehavior: () => isPreparedPlanCurrent() ? preparedBehavior?.behavior ?? null : null,
    readComposition: () => isPreparedPlanCurrent() ? composition : null });
}
