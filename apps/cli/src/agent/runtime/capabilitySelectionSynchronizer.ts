import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { stableDiagnosticCode } from '@/agent/runtime/stableDiagnosticCode';
import type { Metadata } from '@/api/types';
import type { DaemonControlRequestOptions } from '@/daemon/controlClient';
import { readCapabilityLaunchRestartFromMetadataV1, readSessionCapabilityAgentFactsV1, resolveCapabilityApplyTimingV1, type CapabilityApplyTimingInputV1 } from '@happier-dev/protocol/reach/capabilityApplyTimingV1';
import type { RestartSessionRunnerRequestV1, RestartSessionRunnerResultV1 } from '@happier-dev/protocol';
import type { SessionSkillsReapplyRunner } from '@/prompts/skills/runtime/reapplySessionSkills';
import type { RunnerSkillsTransports, RunnerSkillsResult } from '@/prompts/skills/runtime/resolveRunnerSkills';
import type { RunnerMcpRuleObservation } from '@/mcp/runtime/resolveRunnerMcpServers';
import { logger } from '@/ui/logger';
import { resolveSessionCapabilitiesV1 } from '@happier-dev/protocol/reach/resolveSessionCapabilitiesV1';
import { realpathReachRules } from '@/mcp/servers/createRealpathNormalizer';
import { FIRST_PARTY_SKILLS_V1 } from '@happier-dev/protocol/prompts/library/skills/firstPartySkillsV1';
import { areSessionCapabilitySelectionsEquivalentV1, type SessionCapabilitySelectionV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import { readAppliedSessionCapabilitySelectionFromMetadataV1, readSessionCapabilitySelectionFromMetadataV1,
  readPendingCapabilityRuleApplyV1, type CapabilitySelectionApplyV1 } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import { applyCapabilitySelectionApply, projectCapabilitySelectionOwnerMetadata, type CapabilitySelectionApplyFact,
  type CapabilitySelectionOwnerMetadata } from './capabilitySelectionApply';
import { writeSessionOwnerRuntimeFacts, type PublishSessionOwnerRuntimeFacts } from './identity/metadata/ownerRuntimeFacts';

type SkillRuleLaunch = NonNullable<RunnerSkillsResult['reach']>;
type SkillRuleObservation = SkillRuleLaunch & { rules: NonNullable<SkillRuleLaunch['rules']> };

type RecoveryRead<T> = (signal: AbortSignal) =>
  { catalog: object; read: () => Promise<T | null> } | null;

function hasSkillRules(reach: SkillRuleLaunch | undefined): reach is SkillRuleObservation {
  return reach?.rules != null;
}

function describeRuleSelectionChange(applied: string | null, observed: string | null) {
  if (applied === null || observed === null) return { addedIds: null, removedIds: null };
  // These private strings come only from the canonical selected-ID projections below.
  const before: readonly string[] = JSON.parse(applied);
  const after: readonly string[] = JSON.parse(observed);
  const beforeIds = new Set(before), afterIds = new Set(after);
  return { addedIds: [...afterIds].filter(id => !beforeIds.has(id)), removedIds: [...beforeIds].filter(id => !afterIds.has(id)) };
}

export type CapabilitySelectionSynchronizerInput = Readonly<{
  session: Readonly<{
    sessionId: string;
    getMetadataSnapshot: () => Metadata | null;
    updateMetadataAsCurrentPublisher: (update: (metadata: Metadata) => Metadata) => Promise<void>;
    canWriteOwnerMetadata?: () => boolean;
    hasOwnerMetadataAuthority?: () => boolean;
  }>;
  /**
   * A Session-key-only runner can't open these owner keys. It reads them through its daemon,
   * starting from the launch read, and sends its marker writes there as one fact.
   */
  ownerMetadata?: Readonly<{
    initial: CapabilitySelectionOwnerMetadata;
    read: (signal: AbortSignal) => Promise<CapabilitySelectionOwnerMetadata | null>;
    publish: PublishSessionOwnerRuntimeFacts;
  }>;
  agent: CapabilityApplyTimingInputV1['agent'];
  isStarted: () => boolean;
  isSettled: () => boolean;
  skillsRunner?: SessionSkillsReapplyRunner;
  skillsTransports?: RunnerSkillsTransports;
  admittedSkillSelection?: Readonly<{
    initial: readonly string[];
    read: (signal: AbortSignal, accountChangesCursor?: number) => Promise<readonly string[] | null>;
  }>;
  initialSkillRules?: SkillRuleLaunch;
  readSkillRules?: () => SkillRuleObservation | null;
  recoverSkillRules?: RecoveryRead<SkillRuleObservation>;
  initialMcpRules?: (RunnerMcpRuleObservation & Readonly<{ selectedServerIds: readonly string[] }>) | 'unavailable';
  readMcpRules?: () => RunnerMcpRuleObservation | null;
  recoverMcpRules?: RecoveryRead<RunnerMcpRuleObservation>;
  /** Bound through the host's incumbent captured Account subscription. */
  subscribeAccountSettings?: (observe: (accountChangesCursor?: number) => void) => () => void;
  requestRestart?: (request: RestartSessionRunnerRequestV1, options: Pick<DaemonControlRequestOptions, 'signal'>) => Promise<RestartSessionRunnerResultV1>;
}>;

export function createCapabilitySelectionSynchronizer(input: CapabilitySelectionSynchronizerInput) {
  let ownerMetadata = input.ownerMetadata?.initial;
  const snapshot = (): Metadata | null => {
    const metadata = input.session.getMetadataSnapshot();
    return metadata && ownerMetadata ? { ...metadata, ...ownerMetadata } : metadata;
  };
  const write = async (fact: CapabilitySelectionApplyFact) => {
    await writeSessionOwnerRuntimeFacts({
      session: { canWriteOwnerMetadata: () => input.session.canWriteOwnerMetadata?.() ?? true,
        hasOwnerMetadataAuthority: () => input.session.hasOwnerMetadataAuthority?.() ?? true },
      facts: { capabilitySelectionApply: fact },
      writeLocally: () => input.session.updateMetadataAsCurrentPublisher(metadata => applyCapabilitySelectionApply(metadata, fact)),
      publishToDaemon: input.ownerMetadata?.publish,
    });
    // The daemon ran this same compare on the owner layer; keep the local view in step without a re-read.
    const current = snapshot();
    if (!ownerMetadata || !current) return;
    ownerMetadata = projectCapabilitySelectionOwnerMetadata(applyCapabilitySelectionApply(current, fact));
  };
  // Reads run in order, so an older answer never replaces a newer one; apply() waits for the latest.
  let ownerRead: Promise<void> | undefined;
  const readOwnerMetadata = () => {
    const source = input.ownerMetadata;
    if (!source) return;
    ownerRead = (ownerRead ?? Promise.resolve()).then(() => source.read(lifetime.signal)).then(next => {
      if (next) ownerMetadata = next;
    }, (error: unknown) => {
      logger.debug('[CapabilitySelection] Owner selection read unavailable; keeping the last one', { error: String(error) });
    });
  };
  const initialMetadata = snapshot();
  let applied = readAppliedSessionCapabilitySelectionFromMetadataV1(initialMetadata);
  let desired = readSessionCapabilitySelectionFromMetadataV1(initialMetadata);
  let blocked = false;
  let restartAccepted = false;
  let applying: Promise<void> | null = null;
  let waitForNextSettlement = false;
  let metadataApplyScheduled = false;
  let observedAgentFacts = readSessionCapabilityAgentFactsV1(initialMetadata);
  let lastSettledTurnId: string | undefined;
  const lifetime = new AbortController();

  const recover = <T>(source: RecoveryRead<T> | undefined) => {
    type CatalogAttempt = { catalog: object; observation: T | null };
    let current: CatalogAttempt | undefined;
    return {
      observation: () => current?.observation != null && source?.(lifetime.signal)?.catalog === current.catalog
        ? current.observation : null,
      wake() {
        const next = source?.(lifetime.signal);
        if (!next) { current = undefined; return; }
        if (next.catalog === current?.catalog) return;
        const attempt: CatalogAttempt = { catalog: next.catalog, observation: null };
        current = attempt;
        // The turn loop consumes finished observations only.
        void next.read().then(observation => {
          if (current !== attempt || lifetime.signal.aborted) return;
          if (observation === null) { current = undefined; return; }
          attempt.observation = observation;
          syncFromMetadata();
        }).catch(error => {
          if (current === attempt) current = undefined;
          logger.debug('[CapabilitySelection] Recovered catalog selection unavailable', { error: String(error) });
        });
      },
    };
  };
  const recoveredSkills = recover(input.recoverSkillRules);
  const recoveredMcp = recover(input.recoverMcpRules);

  const ruleSelection = (observation: SkillRuleObservation, selection: SessionCapabilitySelectionV1) => {
    const ids = new Set([...observation.rules.map(rule => rule.skillId), ...(selection.skills?.forceIncludeSkillIds ?? []),
      ...FIRST_PARTY_SKILLS_V1.map(skill => skill.skillId)]);
    const resolved = resolveSessionCapabilitiesV1({ context: observation.context, mcp: null,
      isFeatureEnabled: featureId => observation.featureEnabled?.[featureId] === true,
      skills: { items: [...ids].map(skillId => ({ skillId, name: skillId })), rules: realpathReachRules(observation.rules) },
      selection, agentAcceptsUserMcp: false });
    return JSON.stringify(resolved.skills.items.filter(item => item.selected).map(item => item.id).sort());
  };
  const launchSkillRules = input.initialSkillRules;
  const initialRules = hasSkillRules(launchSkillRules) ? launchSkillRules : launchSkillRules ? null : input.readSkillRules?.();
  const serializeSkillIds = (ids: readonly string[]) => JSON.stringify([...ids].sort());
  const initialAdmittedSkills = input.admittedSkillSelection;
  let admittedSkillIds = initialAdmittedSkills ? serializeSkillIds(initialAdmittedSkills.initial) : null;
  let skillRead: Promise<void> | undefined;
  // null is a requested read without a Home cursor (for example on reconnect).
  let pendingSkillWakeCursor: number | null | undefined;
  const readAdmittedSkillSelection = (accountChangesCursor?: number) => {
    if (!initialAdmittedSkills) return;
    pendingSkillWakeCursor = accountChangesCursor === undefined
      ? pendingSkillWakeCursor ?? null
      : Math.max(pendingSkillWakeCursor ?? accountChangesCursor, accountChangesCursor);
    skillRead ??= (async () => {
      while (pendingSkillWakeCursor !== undefined && !lifetime.signal.aborted) {
        const cursor = pendingSkillWakeCursor;
        pendingSkillWakeCursor = undefined;
        try {
          const ids = await initialAdmittedSkills.read(lifetime.signal, cursor ?? undefined);
          admittedSkillIds = ids === null ? null : serializeSkillIds(ids);
        } catch (error) {
          admittedSkillIds = null;
          logger.debug('[CapabilitySelection] Admitted Skill selection unavailable', { error: String(error) });
        }
      }
    })().finally(() => { skillRead = undefined; });
  };
  // Explicit launch resolution is positive evidence even if an earlier runner's
  // pending status survives. A preserved-process attach reading today's rules
  // still cannot infer native application from that observation alone.
  const appliedRuleBaseline = (kind: 'mcp' | 'skills', launch: string | null, observed: string | null = null) => {
    if (launch !== null) return { selection: launch, source: 'launch' as const };
    if (readPendingCapabilityRuleApplyV1(initialMetadata, kind)) return { selection: null, source: 'pending' as const };
    return { selection: observed, source: 'observed' as const };
  };
  const skillBaseline = appliedRuleBaseline('skills',
    initialAdmittedSkills ? admittedSkillIds :
      hasSkillRules(launchSkillRules) ? ruleSelection(launchSkillRules, applied) : launchSkillRules ? serializeSkillIds([]) : null,
    initialRules ? ruleSelection(initialRules, applied) : null);
  let appliedSkillRules = skillBaseline.selection;
  let desiredSkillRules = initialRules ? ruleSelection(initialRules, desired) : appliedSkillRules;
  let skillRulesAvailable = initialRules != null || admittedSkillIds !== null;
  let appliedSkillRuleSource = skillBaseline.source;
  let observedSkillCatalog = initialRules?.catalog ?? null;
  let appliedSkillCatalog = appliedSkillRules === null ? null : observedSkillCatalog;
  const mcpRuleSelection = (observation: RunnerMcpRuleObservation, selection: SessionCapabilitySelectionV1) => {
    const resolved = resolveSessionCapabilitiesV1({ context: observation.context,
      mcp: { ...observation.settings, bindings: realpathReachRules(observation.settings.bindings) },
      mcpPluginItems: observation.mcpPluginItems.map(item => ({ ...item, rules: realpathReachRules(item.rules) })),
      skills: null, selection, agentAcceptsUserMcp: true });
    return JSON.stringify(resolved.mcp.items.filter(item => item.selected).map(item => item.id).sort());
  };
  const initialMcpRules = input.initialMcpRules === 'unavailable' ? null : input.initialMcpRules;
  // A cold launch with no managed catalog delivered no managed servers.
  // A preserved-process attach without launch evidence has an unknown baseline.
  const mcpBaseline = appliedRuleBaseline('mcp', initialMcpRules ? serializeSkillIds(initialMcpRules.selectedServerIds)
    : input.initialMcpRules === 'unavailable' ? serializeSkillIds([]) : null);
  const appliedMcpRules = mcpBaseline.selection;
  let desiredMcpRules = initialMcpRules ? mcpRuleSelection(initialMcpRules, desired) : appliedMcpRules;
  let mcpRulesAvailable = initialMcpRules != null;
  const appliedMcpRuleSource = mcpBaseline.source;
  const appliedMcpCatalog = appliedMcpRules === null ? null : initialMcpRules?.catalog ?? null;
  let observedMcpCatalog = initialMcpRules?.catalog ?? null;

  const observe = () => {
    // A turn can hydrate its captured Prompt Library without an Account update.
    recoveredSkills.wake();
    const next = readSessionCapabilitySelectionFromMetadataV1(snapshot());
    const nextAgentFacts = readSessionCapabilityAgentFactsV1(snapshot());
    if (JSON.stringify(nextAgentFacts) !== JSON.stringify(observedAgentFacts)) blocked = false;
    observedAgentFacts = nextAgentFacts;
    if (!areSessionCapabilitySelectionsEquivalentV1(desired, next)) blocked = false;
    desired = next;
    const rules = initialAdmittedSkills ? null : input.readSkillRules?.() ?? recoveredSkills.observation();
    if (initialAdmittedSkills && admittedSkillIds !== null) {
      if (admittedSkillIds !== desiredSkillRules) blocked = false;
      desiredSkillRules = admittedSkillIds;
    } else if (rules) {
      const nextRules = ruleSelection(rules, desired);
      if (nextRules !== desiredSkillRules) blocked = false;
      desiredSkillRules = nextRules;
      observedSkillCatalog = rules.catalog ?? null;
    }
    skillRulesAvailable = rules != null || admittedSkillIds !== null;
    const mcpRules = input.readMcpRules?.() ?? recoveredMcp.observation();
    if (mcpRules) {
      const nextRules = mcpRuleSelection(mcpRules, desired);
      if (nextRules !== desiredMcpRules) blocked = false;
      desiredMcpRules = nextRules;
      observedMcpCatalog = mcpRules.catalog ?? null;
    }
    mcpRulesAvailable = mcpRules != null;
  };
  const pending = () => ({
    mcp: !areSessionCapabilitySelectionsEquivalentV1({ mcp: applied.mcp }, { mcp: desired.mcp })
      || mcpRulesAvailable && desiredMcpRules !== appliedMcpRules,
    skills: !areSessionCapabilitySelectionsEquivalentV1({ skills: applied.skills }, { skills: desired.skills })
      || skillRulesAvailable && desiredSkillRules !== appliedSkillRules,
  });
  const publishReason = async (captured: Required<SessionCapabilitySelectionV1>, kinds: Readonly<{ mcp: boolean; skills: boolean }>,
    status: NonNullable<CapabilitySelectionApplyV1['mcp']>) => {
    const rulePending = (available: boolean, observed: string | null, appliedRules: string | null) =>
      available ? { rulePending: observed !== appliedRules } : {};
    await write({ op: 'status', status,
      ...(kinds.mcp ? { mcp: { applied: applied.mcp, captured: captured.mcp,
        ...rulePending(mcpRulesAvailable, desiredMcpRules, appliedMcpRules) } } : {}),
      ...(kinds.skills ? { skills: { applied: applied.skills, captured: captured.skills,
        ...rulePending(skillRulesAvailable, desiredSkillRules, appliedSkillRules) } } : {}),
    }).catch(() => {
      logger.debug('[CapabilitySelection] Apply status publication unavailable; selection remains pending');
    });
  };

  const apply = async () => {
    if (ownerRead) await ownerRead;
    if (skillRead) await skillRead;
    observe();
    if (lifetime.signal.aborted || !input.isStarted() || restartAccepted) return;
    const captured = desired;
    const capturedSkillRules = desiredSkillRules;
    const capturedMcpRules = desiredMcpRules;
    const capturedSkillCatalog = observedSkillCatalog;
    const capturedMcpCatalog = observedMcpCatalog;
    const capturedSkillRulesAvailable = skillRulesAvailable;
    const capturedMcpRulesAvailable = mcpRulesAvailable;
    const agent = readSessionCapabilityAgentFactsV1(snapshot()) ?? input.agent;
    const kinds = pending();
    const changes = {
      mcpSelection: !areSessionCapabilitySelectionsEquivalentV1({ mcp: applied.mcp }, { mcp: captured.mcp }),
      skillsSelection: !areSessionCapabilitySelectionsEquivalentV1({ skills: applied.skills }, { skills: captured.skills }),
      mcpRules: mcpRulesAvailable && desiredMcpRules !== appliedMcpRules,
      skillRules: skillRulesAvailable && desiredSkillRules !== appliedSkillRules,
    };
    // Restoration can withdraw a refusal while a busy request awaits its next
    // settlement. It never acknowledges an unavailable observation.
    for (const kind of ['mcp', 'skills'] as const) {
      const available = kind === 'mcp' ? mcpRulesAvailable : skillRulesAvailable;
      if (!kinds[kind] && available && readPendingCapabilityRuleApplyV1(snapshot(), kind)) {
        await write({ op: 'clear', kind });
      }
    }
    if (blocked) return;
    if (!kinds.mcp && !kinds.skills) {
      return;
    }
    // Rules can change without a desired-selection marker. Publish that pending
    // fact before waiting for settlement or native acknowledgment, through the
    // same status owner used for an apply refusal.
    if (kinds.skills && skillRulesAvailable && desiredSkillRules !== appliedSkillRules
      && !readPendingCapabilityRuleApplyV1(snapshot(), 'skills')) {
      await publishReason(captured, { mcp: false, skills: true }, { reason: 'next_turn' });
    }
    if (kinds.mcp && mcpRulesAvailable && desiredMcpRules !== appliedMcpRules
      && !readPendingCapabilityRuleApplyV1(snapshot(), 'mcp')) {
      await publishReason(captured, { mcp: true, skills: false }, { reason: 'next_turn' });
    }
    if (!input.isSettled() || waitForNextSettlement) return;
    const nativeChanged = !areSessionCapabilitySelectionsEquivalentV1(
      { skills: { ...applied.skills, forceIncludeSkillIds: [], forceExcludeSkillIds: [] } },
      { skills: { ...captured.skills, forceIncludeSkillIds: [], forceExcludeSkillIds: [] } });
    const launchRestart = readCapabilityLaunchRestartFromMetadataV1(snapshot());
    if (kinds.skills && !nativeChanged && agent.skillsLiveReload === 'supported' && input.skillsRunner) {
      const runner = input.skillsRunner;
      const capturedRunner = 'readInput' in runner ? (() => {
        const capturedInput = runner.readInput();
        return { ...runner, readInput: () => capturedInput };
      })() : runner;
      const { reapplySessionSkills } = await import('@/prompts/skills/runtime/reapplySessionSkills');
      let appliedSkills = captured.skills;
      let appliedRules = capturedSkillRules;
      const result = await reapplySessionSkills({ ...capturedRunner, onApplied: prepared => {
        if ('readPrepared' in capturedRunner) {
          if (!prepared.appliedSelection || !prepared.selectedIds) throw new Error('Missing admitted Skill application evidence');
          appliedSkills = prepared.appliedSelection;
          appliedRules = serializeSkillIds(prepared.selectedIds);
        }
        capturedRunner.onApplied(prepared);
      } }, input.skillsTransports, lifetime.signal);
      if (result.applied === 'live') {
        await write({ op: 'skills_applied', skills: appliedSkills });
        applied = { ...applied, skills: appliedSkills };
        appliedSkillRules = appliedRules;
        appliedSkillCatalog = capturedSkillCatalog;
        appliedSkillRuleSource = 'observed';
        kinds.skills = false;
      }
    }
    if (!kinds.mcp && !kinds.skills) return;
    const timing = resolveCapabilityApplyTimingV1({ kind: kinds.mcp ? 'mcp_server' : nativeChanged ? 'native_skill' : 'skill',
      sessionRunning: true, agent: { ...agent, skillsLiveReload: 'unsupported' }, launchRestart });
    if (timing.t !== 'next_turn') {
      blocked = true;
      await publishReason(captured, kinds, { reason: timing.t, ...(timing.t === 'restart_to_apply' ? { restartBy: timing.restartBy } : {}) });
      return;
    }
    // The daemon rechecks active turns and approvals immediately before signaling.
    const requestRestart = input.requestRestart ?? (await import('@/daemon/controlClient')).requestDaemonSessionRunnerRestart;
    if (lifetime.signal.aborted || !input.isSettled()) return;
    logger.infoFile('[CapabilitySelection] Requesting runner refresh', {
      sessionId: input.session.sessionId,
      changes: { mcpSelection: kinds.mcp && changes.mcpSelection, skillsSelection: kinds.skills && changes.skillsSelection,
        mcpRules: kinds.mcp && changes.mcpRules, skillRules: kinds.skills && changes.skillRules },
      ruleBaselines: {
        skills: { source: appliedSkillRuleSource, unknown: appliedSkillRules === null, observedAvailable: capturedSkillRulesAvailable,
          appliedCatalog: appliedSkillCatalog, observedCatalog: capturedSkillCatalog,
          ...describeRuleSelectionChange(appliedSkillRules, capturedSkillRules) },
        mcp: { source: appliedMcpRuleSource, unknown: appliedMcpRules === null, observedAvailable: capturedMcpRulesAvailable,
          appliedCatalog: appliedMcpCatalog, observedCatalog: capturedMcpCatalog,
          ...describeRuleSelectionChange(appliedMcpRules, capturedMcpRules) },
      },
    });
    const result = await requestRestart({
      sessionId: input.session.sessionId, mode: 'force_current_cli', reason: 'capability_selection_change',
    }, { signal: lifetime.signal });
    if (lifetime.signal.aborted) return;
    if (result.ok && result.status === 'restarted') {
      restartAccepted = true;
      return;
    }
    const busy = result.status === 'busy' && (result.reasonCode === 'turn_in_progress' || result.reasonCode === 'approval_pending');
    waitForNextSettlement = busy;
    blocked = !busy;
    const refusal = result.reasonCode;
    const refusalTiming = refusal === 'windows_hosted_runner' || refusal === 'not_daemon_started' || refusal === 'not_remote_started'
      ? resolveCapabilityApplyTimingV1({ kind: kinds.mcp ? 'mcp_server' : 'native_skill', sessionRunning: true,
        agent: { ...agent, skillsLiveReload: 'unsupported' }, launchRestart: { refused: refusal } }) : null;
    await publishReason(captured, kinds, refusalTiming?.t === 'restart_to_apply'
      ? { reason: refusalTiming.t, restartBy: refusalTiming.restartBy }
      : { reason: busy ? 'next_turn' : result.status === 'missing_resume_snapshot' ? result.status : result.reasonCode ?? result.status });
  };

  const flush = (): Promise<void> => {
    if (applying) return applying.then(() => {
      // A settlement wake may arrive while the earlier busy-turn publication
      // is finishing. Drain that work, then apply the still-pending change.
      const kinds = pending();
      if (!lifetime.signal.aborted && input.isStarted() && input.isSettled() && !blocked && !restartAccepted
        && !waitForNextSettlement && (kinds.mcp || kinds.skills)) return flush();
      return undefined;
    });
    const attemptedSelection = desired;
    const attemptedSkillRules = desiredSkillRules;
    const attemptedMcpRules = desiredMcpRules;
    applying = apply().catch(async error => {
      if (lifetime.signal.aborted) return;
      blocked = true;
      await publishReason(desired, pending(), { reason: isPluginError(error) ? stableDiagnosticCode(error.code, 'apply_failed') : 'apply_failed' });
    }).finally(() => {
      applying = null;
      if (!lifetime.signal.aborted && !blocked && !waitForNextSettlement && !restartAccepted && input.isSettled()
        && (!areSessionCapabilitySelectionsEquivalentV1(attemptedSelection, desired) || attemptedSkillRules !== desiredSkillRules
          || attemptedMcpRules !== desiredMcpRules)) {
        void flush();
      }
    });
    return applying;
  };
  const syncFromMetadata = () => {
    if (lifetime.signal.aborted) return;
    readOwnerMetadata();
    observe();
    if (!input.isStarted() || metadataApplyScheduled) return;
    metadataApplyScheduled = true;
    void Promise.resolve().then(async () => {
      metadataApplyScheduled = false;
      await flush();
    }).catch(error => logger.debug('[CapabilitySelection] Apply status publication failed', { error: String(error) }));
  };
  const unsubscribeAccountSettings = input.subscribeAccountSettings?.(accountChangesCursor => {
    readAdmittedSkillSelection(accountChangesCursor);
    recoveredMcp.wake();
    syncFromMetadata();
  });
  recoveredSkills.wake();
  recoveredMcp.wake();
  return {
    syncFromMetadata,
    dispose: async () => { lifetime.abort(new Error('Capability selection synchronizer disposed')); unsubscribeAccountSettings?.(); },
    flushBeforeTurn: () => waitForNextSettlement ? Promise.resolve() : flush(),
    flushAfterSettledTurn: (turnId?: string) => {
      if (!input.isSettled()) return Promise.resolve();
      if (turnId !== undefined && turnId === lastSettledTurnId) return applying ?? Promise.resolve();
      lastSettledTurnId = turnId;
      waitForNextSettlement = false;
      return flush();
    },
  };
}
