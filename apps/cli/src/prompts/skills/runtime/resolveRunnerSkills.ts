import type { AgentSessionSkillDelivery } from '@happier-dev/plugin-sdk/agents/runtime';
import { homeInterruption, isHomeReconnectInterruption, type HomeInterruption } from '@/api/client/retryHomeOperation';
import type { SessionSkillPlanV1 } from '@happier-dev/protocol/prompts/library/skills/resolveSessionSkillPlanV1';
import { PromptStackPreparationError } from '@happier-dev/protocol/prompts/library/resolvePromptStackSystemAppendBlocksV1';
import { isPluginSkillIdV1, type SkillLibraryItemV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import type { ReachContextV1 } from '@happier-dev/protocol/reach/resolveReachV1';
import type { StoredSkillRuleV1 } from '@happier-dev/protocol/reach/reachRuleV1';
import type { Metadata } from '@/api/types';
import type { StoredCredentials } from '@/persistence';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { SkillArtifactStore, SkillContentSource } from '../library/readSkillLibraryContent';
import { createStartSkillSource, type StartSkills } from './startSkills';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { resolveAgentSkillsCapability, resolveAgentNativeSkillDirectories } from '@/agent/skills/resolveAgentSkillsCapability';
import { readPromptLibraryCatalogRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { listSessionSkillCandidatesV1, resolveSessionCapabilitiesV1, type ResolveSessionCapabilitiesV1Result } from '@happier-dev/protocol/reach/resolveSessionCapabilitiesV1';
import { readSessionCapabilitySelectionFromMetadataV1 } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import { resolveSkillPlanKindV1 } from '@happier-dev/protocol/prompts/library/skills/resolveSessionSkillPlanV1';
import type { ReadOnlySkillV1 } from '@happier-dev/protocol/prompts/library/skills/firstPartySkillsV1';
import { prepareSessionSkillPlan } from './prepareSessionSkillPlan';
import { readAccountPluginSkills } from '../library/readAccountPluginSkills';
import { ensureSkillSessionDirHttp, releaseSkillSessionDirsHttp } from '@/daemon/controlClient';
import { logger } from '@/ui/logger';
import { skillOwnerKind, type EnsureSkillSessionDirResult } from '../store/skillStore';
import { SkillSessionStartupIdentitySchema } from '../store/controlRoutes';
import { createRealpathNormalizer, realpathReachRules } from '@/mcp/servers/createRealpathNormalizer';
import { readCliProjectPromptStackContext, resolveSessionProjectPromptStack } from '@/agent/prompting/coding/sessionProjectPromptStack';
import { migrateProjectPromptStackSkillRules } from '@/workspaces/projectAccountRows';
import { prepareActivePromptLibraryRecord } from '@/settings/prompts/hydratePromptLibraryCatalog';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { runWithServerHttpBaseUrl, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveFirstPartySkillFeatures } from './resolveFirstPartySkillFeatures';
import type { FeatureId } from '@happier-dev/protocol/features/catalog';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { projectPromptBundleActionEntriesV1, readSkillBundleMarkdownV1 } from '@happier-dev/protocol/prompts/library/promptBundleSchemas';
import { prepareSessionStackSkillMigration } from '@/agent/runtime/startupMetadataUpdate';
import { resolveSessionStackSkillSelectionForMigration } from '@/agent/runtime/mergeSessionMetadataForStartup';
import { traceSkillPreparationPhase } from './traceSkillPreparationPhase';
import type { RunnerSkillsUnavailableReason } from './skillNoticeDetail';
import { SessionSkillSelectionV1Schema, type SessionCapabilitySelectionV1, type SessionSkillSelectionV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import type { ProjectSessionDefaultsContextSelectionV1 } from '@happier-dev/protocol/projects/projectSessionDefaultsSelectionV1';
import type { QualifiedProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

export type ResolveRunnerSkillsInput = Readonly<{
  ownerKey: string; agentId: string; machineId: string; directory: string;
  sessionMetadata: unknown; credentials: StoredCredentials | null;
  readPendingBirthProjectPlacement?: import('@/workspaces/resolveSessionProjectKey').SessionProjectPromptStackInput['readPendingBirthProjectPlacement'];
  /** Launch metadata of this Session's runner. A retained Session snapshot can describe an exited process. */
  sessionRunnerMetadata?: Metadata;
  accountSnapshot: ActiveAccountSettingsSnapshot | null;
  contributes?: Parameters<typeof resolveAgentSkillsCapability>[1];
  skillRuntimeRegistry?: import('@/plugins/runtime/composition/executableTypes').ResolvedExecutablePluginRuntimeRegistry;
  pluginSkills?: readonly ReadOnlySkillV1[];
  agentHasActionChannel: boolean;
  reachContext?: ReachContextV1;
  home?: string | null;
  lifecycle?: 'start' | 'reapply' | 'observe';
  isCurrent?: () => boolean | Promise<boolean>;
  operationContext?: SavedSecretOperationContextV1;
  /** Already-admitted Run selection; detached Runs never fabricate Session metadata. */
  capabilitySelection?: import('@happier-dev/protocol').SessionCapabilitySelectionV1;
  /** Exact admitted Project association; source-only context is not a Project key. */
  projectContext?: ProjectSessionDefaultsContextSelectionV1;
}>;
export type RunnerSkillsResult = Readonly<{
  reach?: Readonly<{ context: ReachContextV1; rules: readonly StoredSkillRuleV1[] | null;
    featureEnabled?: Readonly<Partial<Record<FeatureId, boolean>>>;
    catalog?: Readonly<{ revision: number | 'absent'; authority: 'active' | 'inactive' }>;
    /** The Project this preparation took from the Session; absent when the caller named one. */
    inheritedProject?: QualifiedProjectKeyV1 }>;
  selectedIds?: readonly string[];
  /** Absent content is omitted from the plan. Runs can still require those selected IDs. */
  missingSelectedIds?: ReadonlySet<string>;
  appliedSelection?: import('@happier-dev/protocol/reach/sessionCapabilitySelectionV1').SessionSkillSelectionV1;
  delivery?: AgentSessionSkillDelivery; plan: SessionSkillPlanV1;
  indexItems: readonly SkillLibraryItemV1[]; unavailable?: true;
  /** In-process read of the prepared index; the protected runner uses its admitted skill reader. */
  readIndexedSkill?: (skillId: string) => string | null | undefined;
  /** The rules of a Session's person may add more than the plan names; their device couldn't judge every one. */
  incomplete?: true;
  unavailableReason?: RunnerSkillsUnavailableReason;
  /** The Home was cut off while these Skills were read. A start that can wait reads them again. */
  homeInterrupted?: HomeInterruption['homeInterrupted'];
  failureDetails?: readonly Readonly<{ skillId: string; detail: string }>[];
}>;
export function readRunnerDeliveredSkillItems(runnerSkills: RunnerSkillsResult | null | undefined) {
  if (!runnerSkills || runnerSkills.unavailable) return null;
  return runnerSkills.plan.items.filter(item => item.state === 'delivered')
    .map(({ skillId, name, digest }) => ({ skillId, name, digest }));
}
export type RunnerSkillsTransports = Readonly<{
  artifacts?: SkillArtifactStore;
  ensureSessionDir?: (input: Readonly<{
    materialization?: 'copy';
    ownerKey: string; items: readonly Readonly<{ skillId: string; name: string; sourceFolderName?: string; digest: string; files: import('@happier-dev/protocol/prompts/library/promptBundleSchemas').PromptBundleEntryV1[] }>[];
    nativeDisables: readonly Readonly<{ name: string; path: string }>[];
  }>) => Promise<EnsureSkillSessionDirResult>;
}>;

/** Preserve the captured Account authority across asynchronous resolution and native acknowledgement. */
export function createRunnerSkillsCurrentnessCheck(input: ResolveRunnerSkillsInput): () => Promise<void> {
  const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
  const scopeKey = (input.operationContext ? input.operationContext.readSnapshot() : input.accountSnapshot)?.scopeKey;
  return async () => {
    if (input.isCurrent && !await input.isCurrent()) throw new Error('scope-retired');
    if (input.operationContext && (input.operationContext.credentials.token !== input.credentials?.token
      || !await input.operationContext.isCurrent())) throw new Error('scope-retired');
    if (scopeKey && (!input.credentials || resolveAccountSettingsScopeKey(input.credentials) !== scopeKey)) throw new Error('scope-retired');
    if (scopeKey && !input.operationContext && !input.isCurrent && (getActiveAccountSettingsSnapshot()?.scopeKey !== scopeKey
      || getActiveAccountSettingsSnapshotLifetimeToken() !== lifetime)) throw new Error('scope-retired');
  };
}

type RunSkillsScope =
  | Readonly<{ kind: 'withheld' }>
  /** An Account that is closed on this Machine; the Skills chosen for its Session may have come with the start. */
  | Readonly<{ kind: 'sealed'; startSkills?: StartSkills }>
  | Readonly<{ kind: 'requester'; operationContext: SavedSecretOperationContextV1 }>;
type RunnerSkillsPreparationInput =
  | (ResolveRunnerSkillsInput & Readonly<{ run?: never }>)
  | (Omit<ResolveRunnerSkillsInput, 'credentials' | 'accountSnapshot' | 'operationContext'> & Readonly<{
      run: RunSkillsScope;
      credentials?: never;
      accountSnapshot?: never;
      operationContext?: never;
    }>);

export async function resolveRunnerSkills(input: RunnerSkillsPreparationInput, transports: RunnerSkillsTransports = {}): Promise<RunnerSkillsResult> {
  const { run } = input;
  if (run?.kind === 'withheld') return { plan: { plan: 'none', items: [], nativeDisables: [], diagnostics: [] }, indexItems: [] };
  if (run?.kind === 'sealed' && run.startSkills && (skillOwnerKind(input.ownerKey) === 'detached_run' || !input.projectContext?.projectRef)) return resolveStartSkills(input, run.startSkills, transports);
  const ownerKind = skillOwnerKind(input.ownerKey);
  if (run?.kind === 'sealed' || (!run && ownerKind !== 'session')) {
    const selected = input.capabilitySelection?.skills;
    const plan = { plan: 'none' as const, items: [], nativeDisables: [], diagnostics: [] };
    if (run?.kind === 'sealed' && !input.projectContext?.projectRef && !selected?.forceIncludeSkillIds.length
      && !selected?.forceExcludeSkillIds.length && !selected?.excludeNativeSkillNames.length) {
      // A Run without private demand can open without any Account material.
      return { plan, indexItems: [] };
    }
    return { plan, indexItems: [], unavailable: true, unavailableReason: 'requester_account_context_unavailable' };
  }
  const normalized: ResolveRunnerSkillsInput = run?.kind === 'requester'
    ? { ...input, credentials: run.operationContext.credentials, accountSnapshot: null, operationContext: run.operationContext }
    : { ...input, credentials: input.credentials ?? null, accountSnapshot: input.accountSnapshot ?? null };
  return normalized.operationContext
    ? runWithServerHttpBaseUrl(normalized.operationContext.serverHttpBaseUrl, () => resolveRunnerSkillsForHome(normalized, transports))
    : resolveRunnerSkillsForHome(normalized, transports);
}

export function readExplicitRunSkillIds(selection: ResolveRunnerSkillsInput['capabilitySelection']): readonly string[] {
  const skills = selection?.skills;
  return skills?.forceIncludeSkillIds.filter(id => !skills.forceExcludeSkillIds.includes(id)) ?? [];
}

export function readRequiredRunSkillFailure(
  result: RunnerSkillsResult, selection: ResolveRunnerSkillsInput['capabilitySelection'], reopeningRetainedRun = false,
): string | undefined {
  if (result.unavailableReason === 'requester_account_context_unavailable' || result.unavailableReason === 'skill_rules_changed') {
    return result.unavailableReason;
  }
  const included = readExplicitRunSkillIds(selection);
  if (!included.length) return undefined;
  return result.unavailableReason
    ?? result.plan.items.find(item => included.includes(item.skillId) && item.state === 'unavailable')?.reason
    ?? (!reopeningRetainedRun && included.some(id => result.missingSelectedIds?.has(id)) ? 'content_unreadable' : undefined);
}

/** Plans the selected Skills and puts their folder on this Machine, whoever's library they come from. */
async function deliverSelectedSkills({ input, selected, selection, agentSkills, artifacts, pluginSkills, additionalProjectDirectories,
  lifecycle, current, detached, reach }: Readonly<{
  input: Pick<ResolveRunnerSkillsInput, 'ownerKey' | 'agentHasActionChannel' | 'directory' | 'home' | 'sessionMetadata' | 'sessionRunnerMetadata'>;
  selected: ResolveSessionCapabilitiesV1Result['skills'];
  selection: SessionCapabilitySelectionV1['skills'];
  agentSkills: ReturnType<typeof resolveAgentSkillsCapability>;
  artifacts: SkillContentSource;
  pluginSkills?: readonly ReadOnlySkillV1[];
  /** Folders the person's own Agent Settings name. A start whose Account is closed here has none. */
  additionalProjectDirectories?: Awaited<ReturnType<typeof resolveAgentNativeSkillDirectories>>;
  lifecycle: 'start' | 'reapply';
  current: () => Promise<void>;
  detached: boolean;
  reach?: RunnerSkillsResult['reach'];
}>, transports: RunnerSkillsTransports): Promise<RunnerSkillsResult> {
  const selectedIds = selected.items.filter(item => item.selected).map(item => item.id);
  const { plan, contents, nativeSkills, missingSelectedIds } = await traceSkillPreparationPhase('plan', () => prepareSessionSkillPlan({ artifacts, selected, agentSkills, pluginSkills,
    purpose: lifecycle, agentHasActionChannel: input.agentHasActionChannel, directory: input.directory,
    additionalProjectDirectories, home: input.home, assertCurrent: current }));
  const found = { ...(reach ? { reach } : {}), ...(missingSelectedIds.size ? { missingSelectedIds } : {}) };
  await current();
  if (nativeSkills === null) return { ...found, selectedIds, plan, indexItems: [] };
  // Startup can deliver readable items, but a failed live read cannot withdraw the retained folder's content.
  if (lifecycle === 'reapply' && plan.items.some(item => item.reason === 'content_unreadable')) {
    return { ...found, plan, indexItems: [], unavailable: true, unavailableReason: 'content_unreadable' };
  }
  const delivered = () => plan.items.filter(item => item.state === 'delivered');
  if (plan.plan === 'index') {
    const indexed = new Map<string, NonNullable<ReturnType<typeof contents.get>>>();
    for (const { skillId } of delivered()) {
      const content = contents.get(skillId);
      if (content) indexed.set(skillId, content);
    }
    return {
      ...found, selectedIds, plan,
      indexItems: Array.from(indexed.values(), content => content.item),
      readIndexedSkill: skillId => {
        const content = indexed.get(skillId);
        if (!content) return undefined;
        return content.item.userInvocable ? readSkillBundleMarkdownV1(content.body.entries) : null;
      },
    };
  }
  // Unknown native state cannot change a retained folder, including on a later live reapply.
  if (nativeSkills.status === 'failed') return { ...found, plan, indexItems: [], unavailable: true, unavailableReason: 'native_scan_failed' };
  const nativeDisables = plan.nativeDisables.filter(item => item.state === 'applied').map(({ name, path }) => ({ name, path }));
  try {
    const result = await traceSkillPreparationPhase('materialization', () => (transports.ensureSessionDir ?? (content => {
      const owner = skillOwnerKind(content.ownerKey);
      if (owner === 'detached_run') return ensureSkillSessionDirHttp(content);
      const isRun = owner === 'session_run';
      const metadata = isRun ? input.sessionMetadata : input.sessionRunnerMetadata;
      const identity = SkillSessionStartupIdentitySchema.safeParse({
        pid: isRun ? (metadata && typeof metadata === 'object' ? Reflect.get(metadata, 'hostPid') : undefined) : process.pid,
        metadata,
      });
      if (!identity.success) throw Object.assign(new Error('Skill parent identity is unavailable'), { code: 'skills_unavailable' });
      return ensureSkillSessionDirHttp(content, {}, identity.data);
    }))({ ownerKey: input.ownerKey,
      ...(agentSkills.materialization ? { materialization: agentSkills.materialization } : {}),
      items: delivered().map(item => ({ skillId: item.skillId, name: item.name, digest: item.digest,
        ...(contents.get(item.skillId)!.item.sourceFolderName ? { sourceFolderName: contents.get(item.skillId)!.item.sourceFolderName } : {}),
        files: projectPromptBundleActionEntriesV1(contents.get(item.skillId)!.body.entries) })), nativeDisables }));
    try {
      await current();
    } catch (error) {
      if (detached) {
        await releaseSkillSessionDirsHttp(input.ownerKey).catch(() => {
          logger.debug('[skills] Detached Run skill cleanup failed after preparation was refused');
        });
      }
      throw error;
    }
    const failures = new Set(result.failed.map(item => item.skillId));
    for (const item of plan.items) if (failures.has(item.skillId)) { item.state = 'unavailable'; item.reason = 'materialize_failed'; }
    return { ...found, selectedIds, appliedSelection: SessionSkillSelectionV1Schema.parse(selection ?? {}), plan, indexItems: [],
      failureDetails: result.failed.flatMap(item => item.detail ? [{ skillId: item.skillId, detail: item.detail }] : []),
      delivery: { pluginRoot: result.pluginRoot, skillsRoot: result.skillsRoot,
      items: result.items, nativeDisables } };
  } catch (error) {
    if (error instanceof Error && (error.message === 'skill_rules_changed' || error.message === 'scope-retired')) throw error;
    const code: unknown = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
    const failureDetails = typeof code === 'string' ? delivered().map(item => ({ skillId: item.skillId, detail: code })) : undefined;
    for (const item of plan.items) if (item.state === 'delivered') { item.state = 'unavailable'; item.reason = 'materialize_failed'; }
    return { ...found, plan, indexItems: [], unavailable: true, unavailableReason: 'materialize_failed', ...(failureDetails ? { failureDetails } : {}) };
  }
}

/**
 * The Skills a person's choice and rules bring to their Session on this Machine, whose Account is closed here. Their files came with
 * the start and stay in memory; one that didn't come is named as unreadable. Their device applied the rules, so what a rule brought
 * stays unless a Run leaves it out. No rule, Project or library of either person is read here.
 */
async function resolveStartSkills(input: RunnerSkillsPreparationInput, startSkills: StartSkills,
  transports: RunnerSkillsTransports): Promise<RunnerSkillsResult> {
  const agentSkills = resolveAgentSkillsCapability(input.agentId, input.contributes);
  const emptyPlan: SessionSkillPlanV1 = { plan: resolveSkillPlanKindV1({ agentSkills, agentHasActionChannel: input.agentHasActionChannel }),
    items: [], nativeDisables: [], diagnostics: [] };
  if (emptyPlan.plan === 'none') return { plan: emptyPlan, indexItems: [], selectedIds: [] };
  const own = input.capabilitySelection?.skills;
  const selection: SessionSkillSelectionV1 = { v: 1, forceExcludeSkillIds: [], excludeNativeSkillNames: [], ...own,
    forceIncludeSkillIds: [...new Set([...startSkills.chosen.filter(item => item.rule || !own).map(item => item.skillId), ...(own?.forceIncludeSkillIds ?? [])])] };
  const names = new Map(startSkills.chosen.map(item => [item.skillId, item.name]));
  const selected = resolveSessionCapabilitiesV1({ mcp: null, isFeatureEnabled: () => true, agentAcceptsUserMcp: false,
    context: { machineId: input.machineId, machinePlatform: process.platform === 'win32' ? 'win32' : 'posix',
      directory: input.directory, projectKey: null, agentId: input.agentId },
    skills: { items: selection.forceIncludeSkillIds.map(skillId => ({ skillId, name: names.get(skillId) ?? skillId })), rules: [] },
    selection: { skills: selection } }).skills;
  const selectedIds = selected.items.filter(item => item.selected).map(item => item.id);
  const lifecycle = input.lifecycle ?? 'start';
  if (lifecycle === 'observe') return { selectedIds, plan: emptyPlan, indexItems: [] };
  const current = async () => { if (input.isCurrent && !await input.isCurrent()) throw new Error('scope-retired'); };
  try {
    const result = await deliverSelectedSkills({ input, selected, selection, agentSkills, artifacts: createStartSkillSource(startSkills), lifecycle, current,
      detached: skillOwnerKind(input.ownerKey) === 'detached_run' }, transports);
    return startSkills.incomplete ? { ...result, incomplete: true } : result;
  } catch (error) {
    return { plan: emptyPlan, indexItems: [], unavailable: true,
      unavailableReason: error instanceof Error && error.message === 'scope-retired' ? 'scope-retired' : 'skill_plan_unavailable' };
  }
}

async function resolveRunnerSkillsForHome(input: ResolveRunnerSkillsInput, transports: RunnerSkillsTransports): Promise<RunnerSkillsResult> {
  const credentials = input.credentials;
  const agentSkills = resolveAgentSkillsCapability(input.agentId, input.contributes);
  const kind = resolveSkillPlanKindV1({ agentSkills, agentHasActionChannel: input.agentHasActionChannel });
  const emptyPlan: SessionSkillPlanV1 = { plan: kind, items: [], nativeDisables: [], diagnostics: [] };
  if (kind === 'none') return { plan: emptyPlan, indexItems: [], selectedIds: [] };
  const detached = skillOwnerKind(input.ownerKey) === 'detached_run';
  const admittedProject = input.projectContext?.projectRef;
  if (!credentials) return { plan: emptyPlan, indexItems: [], unavailable: true, unavailableReason: 'requester_account_context_unavailable' };
  const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
  const checkAccount = createRunnerSkillsCurrentnessCheck(input);
  let selectedCatalog: NonNullable<NonNullable<RunnerSkillsResult['reach']>['catalog']> | undefined;
  const current = async () => {
    await checkAccount();
    if (!input.operationContext || !selectedCatalog) return;
    const snapshot = input.operationContext.readSnapshot();
    // A catalog refresh is still resolving the rules, so read that key before
    // deciding whether the rules that this Run selected have changed.
    const latest = snapshot?.scopeKey && snapshot.promptLibraryCatalog?.status === 'loading'
      ? await prepareActivePromptLibraryRecord({
        credentials, key: 'skill-rules', scopeKey: snapshot.scopeKey, lifetimeToken: lifetime,
        operationContext: input.operationContext,
      })
      : snapshot?.promptLibraryCatalog && readPromptLibraryCatalogRecordV1({
        catalog: snapshot.promptLibraryCatalog, key: 'skill-rules',
        rawSettings: snapshot.source === 'none' ? undefined : snapshot.rawSettings,
      });
    if (latest?.status !== 'ready' || latest.revision !== selectedCatalog.revision || latest.authority !== selectedCatalog.authority) {
      throw new Error('skill_rules_changed');
    }
  };
  let unavailableReason: RunnerSkillsUnavailableReason = 'project_context_unavailable';
  let reach: RunnerSkillsResult['reach'];
  try {
    await current();
    let snapshot = input.operationContext ? input.operationContext.readSnapshot() : input.accountSnapshot;
    const scopeKey = snapshot?.scopeKey;
    // Project legacy context is a current producer of rules, including for a first Session with no Project rule yet.
    // Keep identity, shared/personal context and the migration receipt on that single preparation path.
    const project = await traceSkillPreparationPhase('project_context', async () => {
      if (detached || admittedProject) {
        if (!admittedProject) {
          // A detached Run has no Session association to resolve. Absent an
          // admitted Project, its selected skills use requester-global scope.
          return { entries: [], projectKey: null, skillMigration: { status: 'ready' as const } };
        }
        // An admitted Run Project is already exact custody. Do not resolve a
        // second association from cwd: distinct admitted Projects can share it.
        const named = await readCliProjectPromptStackContext({ credentials, projectRef: admittedProject,
          ...(input.operationContext ? { operationContext: input.operationContext } : {}) });
        const skillMigration = await migrateProjectPromptStackSkillRules({ credentials, serverId: admittedProject.serverId,
          serverHttpBaseUrl: input.operationContext?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
          projectKey: admittedProject.projectKey, entries: named.entries,
          ...(input.operationContext ? { operationContext: input.operationContext } : {}) });
        return { entries: named.entries, projectKey: admittedProject.projectKey, skillMigration };
      }
      return resolveSessionProjectPromptStack({ credentials,
        metadata: input.sessionMetadata,
        machineId: input.machineId, directory: input.directory, operationContext: input.operationContext,
        readPendingBirthProjectPlacement: input.readPendingBirthProjectPlacement,
      });
    });
    await current();
    if (project.skillMigration.status !== 'ready') return { plan: emptyPlan, indexItems: [], unavailable: true,
      unavailableReason: 'project_skill_migration_unavailable', ...homeInterruption(project.skillMigration) };
    const inheritedProject = project.projectKey !== null && 'workspaceRef' in project && project.workspaceRef
      ? { serverId: project.workspaceRef.serverId, projectKey: project.projectKey } : undefined;
    if (project.projectKey !== null) snapshot = input.operationContext
      ? input.operationContext.readSnapshot() : getActiveAccountSettingsSnapshot();
    const normalizePath = createRealpathNormalizer();
    const context: ReachContextV1 = input.reachContext ?? {
      machineId: input.machineId, machinePlatform: process.platform === 'win32' ? 'win32' : 'posix',
      directory: normalizePath(input.directory), projectKey: project.projectKey, agentId: input.agentId,
    };
    const readUnavailable = (reason: RunnerSkillsUnavailableReason, failure?: unknown): RunnerSkillsResult => ({
      plan: emptyPlan, indexItems: [], unavailable: true, unavailableReason: reason, ...homeInterruption(failure),
      reach: { context, rules: null },
    });
    // A Session's own Account wakes can start hydration before skills admission.
    // Loading is outstanding demand, not a completed unavailable rules read.
    const capture = input.operationContext?.readLaunchCatalogRevisions;
    const refresh = capture !== undefined && capture().skillRules === undefined;
    if ((refresh || !snapshot?.promptLibraryCatalog || snapshot.promptLibraryCatalog.status === 'loading'
      || isHomeReconnectInterruption(snapshot.promptLibraryCatalog)) && scopeKey) {
      unavailableReason = 'skill_rules_unavailable';
      await traceSkillPreparationPhase('skill_rules', () => prepareActivePromptLibraryRecord({ credentials, key: 'skill-rules', scopeKey,
        lifetimeToken: lifetime, ...(refresh ? { refresh } : {}),
        ...(input.operationContext ? { operationContext: input.operationContext } : {}) }));
      await current(); snapshot = input.operationContext ? input.operationContext.readSnapshot() : getActiveAccountSettingsSnapshot();
    }
    if (!snapshot?.promptLibraryCatalog) return readUnavailable('catalog-unobserved');
    const rulesRead = readPromptLibraryCatalogRecordV1({ catalog: snapshot.promptLibraryCatalog, key: 'skill-rules',
      rawSettings: snapshot.source === 'none' ? undefined : snapshot.rawSettings });
    if (rulesRead.status !== 'ready' || rulesRead.record.key !== 'skill-rules') {
      return readUnavailable(rulesRead.status === 'unavailable' ? rulesRead.reason : 'invalid-stored-content', rulesRead);
    }
    selectedCatalog = { revision: rulesRead.revision, authority: rulesRead.authority };
    const rules = rulesRead.record.value.rules;
    unavailableReason = 'session_skill_selection_unavailable';
    const own = input.capabilitySelection?.skills;
    const [retained, featureEnabled] = await Promise.all([
      own ? null : traceSkillPreparationPhase('session_selection', () => prepareSessionStackSkillMigration(input.sessionMetadata, { credentials,
        accountSnapshot: snapshot, operationContext: input.operationContext, projectEntries: project.entries })),
      resolveFirstPartySkillFeatures({ serverUrl: resolveServerHttpBaseUrl(), settings: snapshot.settings }),
    ]);
    await current();
    if (retained?.status === 'unavailable') return { plan: emptyPlan, indexItems: [], unavailable: true, unavailableReason };
    let selection = own ?? readSessionCapabilitySelectionFromMetadataV1(input.sessionMetadata).skills;
    if (retained?.migration) {
      const migrated = resolveSessionStackSkillSelectionForMigration(input.sessionMetadata, retained.migration);
      if (migrated.status === 'unavailable') return { plan: emptyPlan, indexItems: [], unavailable: true, unavailableReason };
      if (migrated.status === 'updated') selection = migrated.selection;
    }
    const artifacts = transports.artifacts ?? createCredentialedAccountArtifactStore(credentials);
    const normalizedRules = realpathReachRules(rules, normalizePath);
    // Reach and Session overrides name every possible delivery candidate.
    // Full Account inventory belongs to library/preview reads, not launch.
    const candidates = listSessionSkillCandidatesV1(rules, selection);
    const selected = resolveSessionCapabilitiesV1({ context, mcp: null,
      isFeatureEnabled: featureId => featureEnabled[featureId] === true,
      skills: { items: candidates.map(skillId => ({ skillId, name: skillId })), rules: normalizedRules },
      selection: { skills: selection }, agentAcceptsUserMcp: false }).skills;
    const selectedIds = selected.items.filter(item => item.selected).map(item => item.id);
    reach = { context, rules, featureEnabled, catalog: selectedCatalog, ...(inheritedProject ? { inheritedProject } : {}) };
    const lifecycle = input.lifecycle ?? 'start';
    if (lifecycle === 'observe') return { reach, selectedIds, plan: emptyPlan, indexItems: [] };
    const requiredPluginIds = selectedIds.filter(isPluginSkillIdV1);
    const settings = snapshot.settings;
    const [pluginSkills, additionalProjectDirectories] = await Promise.all([
      input.pluginSkills
        ? Promise.resolve(input.pluginSkills.filter(skill => requiredPluginIds.includes(skill.skillId)))
        : traceSkillPreparationPhase('plugin_content', () => readAccountPluginSkills({ credentials,
          settings, skillIds: requiredPluginIds, serverHttpBaseUrl: input.operationContext?.serverHttpBaseUrl,
          isCurrent: async () => { await current(); return true; } })),
      resolveAgentNativeSkillDirectories(input.agentId, {
        catalog: input.contributes, sessionMetadata: input.sessionMetadata,
        registry: input.skillRuntimeRegistry, operationContext: input.operationContext,
      }),
    ]);
    await current();
    unavailableReason = 'skill_plan_unavailable';
    return await deliverSelectedSkills({ input, selected, selection, agentSkills, artifacts, pluginSkills,
      additionalProjectDirectories, lifecycle, current, detached, reach }, transports);
  } catch (error) {
    // Required Project context shares prompt preparation's failure and recovery
    // owner; an unavailable optional skill plan cannot replace that disposition.
    if (error instanceof PromptStackPreparationError) throw error;
    if (error instanceof Error && (error.message === 'skill_rules_changed' || error.message === 'scope-retired')) {
      return { plan: emptyPlan, indexItems: [], unavailable: true, unavailableReason: error.message };
    }
    return { ...(reach ? { reach } : {}), plan: emptyPlan, indexItems: [], unavailable: true, unavailableReason, ...homeInterruption(error) };
  }
}
