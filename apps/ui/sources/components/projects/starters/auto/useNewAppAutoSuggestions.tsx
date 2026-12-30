import { keepNewAppFactsTogether } from '../keepNewAppFactsTogether';
import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { isLlmTaskRunnerAutoV1, type LlmTaskRunnerChoiceV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerConfigV1';
import { validateDeploySuggestionV1 } from '@happier-dev/protocol/deployments/suggestions/deploySuggestionsV1';
import type { InteractionTransientQuestionAnswerV1 } from '@happier-dev/protocol/plugins/interactions/transientV1';
import type {
  DeploySuggestionCatalogV1,
  DeploySuggestionRecommendationV1,
} from '@happier-dev/protocol/deployments/suggestions/deploySuggestionsV1';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import type { SetupStep } from '@/components/ui/setupBlocks/SetupSteps';
import {
  suggestDeploySetup,
  type DeploySuggestionOutcome,
  type DeploySuggestionProgress,
  type DeploySuggestionUnavailableMachine,
} from '@/execution/llmTasks/suggestDeploySetup';
import type { LlmTaskRunStop } from '@/execution/llmTasks/runLlmTaskInWorkspace';
import { isUsageLimitedRuntimeIssue, presentExecutionRunFailureSummary } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { describeAgentReadinessCause } from '@/components/sessions/model/sessionReadinessPresentation';
import { useDeploymentSuggestionRunner } from '@/components/settings/deployments/DeploySuggestionRunnerSetting';
import { acknowledgeActionOperationSettlementPresented } from '@/sync/domains/actionOperations/acknowledgeActionOperationPresented';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerProfileIdentifiersEquivalent, getActiveServerId, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { useProjectSource } from '@/components/projects/sources/useProjectSources';
import { useStorage } from '@/sync/domains/state/storageStore';
import { buildQualifiedConnectedAccountLocalSubjectId } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { t } from '@/text';

import type {
  NewAppAutoMachine,
  NewAppAutoView,
} from './NewAppAutoStep';
import { deploySuggestionCardId, deploySuggestionCardIndex, presentDeploySuggestionCard, useDeclaredTargetPlans } from './DeploySuggestionCards';

type SuggestionFollowUp = Readonly<{
  answers?: Readonly<Record<string, InteractionTransientQuestionAnswerV1>>;
  note?: string;
}>;

type Runner = Extract<DeploySuggestionProgress, { kind: 'runner' }>;
type Phase =
  | Readonly<{ kind: 'describe' }>
  | Readonly<{
      kind: 'working';
      counts:
        | Extract<DeploySuggestionProgress, { kind: 'catalog' }>['counts']
        | null;
      runner: Runner | null;
      running: boolean;
      stop: 'idle' | 'stopping' | Readonly<{ refused: string }>;
    }>
  | Readonly<{
      kind: 'settled';
      outcome: Exclude<DeploySuggestionOutcome, { kind: 'stopped' | 'stopRefused' }>;
      runner: Runner | null;
      /** The person skipped the questions that came with these cards. */
      skippedQuestions?: boolean;
      retryChoice?: LlmTaskRunnerChoiceV1;
      /** Cards a Session's agent checked and handed over: they say so, as the lab's Source row and footer do (jdF-autoRecs). */
      origin?: 'session';
      /** Accepted execution run whose settlement this mounted surface took in place. */
      runId?: string;
    }>;

export type NewAppAutoChosen = Readonly<{
  recommendation: DeploySuggestionRecommendationV1;
  catalog: DeploySuggestionCatalogV1;
}>;

/**
 * Describe your app's state: the person's description and what the suggestion owner (`suggestDeploySetup`) last
 * reported. Stop requests cancellation of the accepted Run; the owner settles it once (Accepted imperfections:
 * closing drops the run, the description stays while the dialog is open).
 */
export function useNewAppAutoSuggestions(
  params: Readonly<{ serverId: string | null; active: boolean; projectSourceId: string | null;
    initial?: Readonly<{ description: string; chosen: NewAppAutoChosen }> | null }>,
) {
  const { theme } = useUnistyles();
  const router = useRouter();
  const { binding } = useServerCredentialAccountScopeBinding(params.active ? params.serverId : null);
  const { source, resolveSource } = useProjectSource(binding ?? null, params.projectSourceId);
  const sourceOwner = source?.source.owner;
  const primaryTeamId = sourceOwner?.kind === 'team' ? sourceOwner.teamId : null;
  const runnerChoice = useDeploymentSuggestionRunner(binding ?? null);
  const [description, setDescription] = React.useState(params.initial?.description ?? '');
  const [phase, setPhase] = React.useState<Phase>(() => params.initial ? {
    kind: 'settled', outcome: { kind: 'recommendations', recommendations: [params.initial.chosen.recommendation], catalog: params.initial.chosen.catalog, dropped: [] }, runner: null, origin: 'session',
  } : { kind: 'describe' });
  const [chosenCardId, setChosenCardId] = React.useState<string | null>(params.initial ? deploySuggestionCardId(0) : null);
  const abort = React.useRef<AbortController | null>(null);
  const round = React.useRef<Readonly<{
    scope: ServerAccountScope;
    description: string;
    followUp: SuggestionFollowUp | undefined;
    snapshot: Readonly<{ catalog: DeploySuggestionCatalogV1; connections: string; connectionChange: number }> | undefined;
  }> | null>(null);
  const connections = useStorage((state) => params.serverId && areServerProfileIdentifiersEquivalent(getActiveServerId(), params.serverId)
    ? connectionsKey(state.profile.connectedAccountsV4) : '', connectionKeys);
  const connectionChange = React.useRef(0);
  const observesConnections = phase.kind !== 'describe';
  React.useEffect(() => {
    if (!params.serverId || !observesConnections) return;
    return subscribeHomeAccountChange(event => {
      if (event.connectedAccountProfileAffects && !areServerProfileIdentifiersEquivalent(getActiveServerId(), event.serverId)) {
        connectionChange.current++;
      }
    }, { serverIds: [params.serverId] });
  }, [params.serverId, observesConnections]);
  const runStop = React.useRef<LlmTaskRunStop | null>(null);
  const lastRecommendations = React.useRef<Extract<DeploySuggestionOutcome, { kind: 'recommendations' }> | null>(null);

  // Stop is a request: the step stays on the Run until its target confirms the stop, and a refusal stays on screen.
  const stop = React.useCallback(() => {
    const controller = abort.current;
    // Nothing is running: a settled answer stays for when the person comes back to it (DESIGN-ACCEPT-2 K-BACK).
    if (!controller) return;
    setPhase((current) => (current.kind === 'working' ? { ...current, stop: 'stopping' } : current));
    const requestStop = runStop.current;
    if (!requestStop) {
      // Only suggestion setup is running. There is no Run to observe yet.
      controller.abort();
      return;
    }
    void requestStop().then((result) => {
      if (!result || abort.current !== controller) return;
      if (result.ok) {
        if (result.outcome === 'already_finished') return;
        abort.current = null;
        runStop.current = null;
        controller.abort();
        setPhase({ kind: 'describe' });
        return;
      }
      setPhase((current) => (current.kind === 'working' ? { ...current, stop: { refused: result.errorCode } } : current));
    });
  }, []);
  // Leaving the step or closing the dialog stops a run still going (request_response, ephemeral); its answer, once
  // settled, is kept.
  React.useEffect(() => {
    if (params.active || !abort.current) return;
    abort.current.abort();
    abort.current = null;
    runStop.current = null;
    setPhase({ kind: 'describe' });
  }, [params.active]);
  const mounted = React.useRef(true);
  React.useEffect(() => () => {
    mounted.current = false;
    abort.current?.abort();
    abort.current = null;
  }, []);
  React.useEffect(() => {
    if (!params.active || !params.serverId || phase.kind !== 'settled' || !phase.runId) return;
    acknowledgeActionOperationSettlementPresented({ serverId: params.serverId, operationId: phase.runId });
  }, [params.active, params.serverId, phase]);

  const retryChoice = phase.kind === 'settled' ? phase.retryChoice : undefined;
  const changeRetryChoice = React.useCallback((choice: LlmTaskRunnerChoiceV1) => setPhase(current =>
    current.kind === 'settled' && current.outcome.kind === 'failed' ? { ...current, retryChoice: choice } : current), []);

  const runSuggestion = React.useCallback((request?: SuggestionFollowUp | 'retry') => {
    if (!params.serverId || !description.trim() || runnerChoice === undefined || !binding?.isCurrent()) return;
    const { scope } = binding;
    const { serverId } = scope;
    const previous = round.current?.description === description && areServerAccountScopesEqual(round.current.scope, scope)
      ? round.current : null;
    const followUp = request === 'retry' ? previous?.followUp : request && {
      answers: request.answers ? { ...previous?.followUp?.answers, ...request.answers } : previous?.followUp?.answers,
      note: request.note ?? previous?.followUp?.note,
    };
    const snapshot = followUp ? previous?.snapshot : undefined;
    const startingConnectionChange = connectionChange.current;
    if (!followUp) { round.current = null; lastRecommendations.current = null; }
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    if (!followUp) setChosenCardId(null);
    runStop.current = null;
    setPhase({ kind: 'working', counts: null, runner: null, running: false, stop: 'idle' });
    let runner: Runner | null = null;
    let runId: string | undefined;
    void (async (): Promise<DeploySuggestionOutcome> => {
      const source = params.projectSourceId ? await resolveSource() : null;
      if (controller.signal.aborted || !binding.isCurrent()) return { kind: 'stopped' };
      if (params.projectSourceId && !source) return { kind: 'failed', stage: 'setup', code: 'source_unavailable' };
      const projectContext = source?.owner?.kind === 'team' ? { sourceRef: {
        serverId: getServerProfileById(serverId)?.serverIdentityId ?? serverId, sourceId: source.id,
      } } : undefined;
      return suggestDeploySetup({
        serverId,
        description,
        ...(projectContext ? { projectContext } : {}),
        // A connect since the snapshot changes catalog facts: the follow-up reads the catalog once more.
        ...(snapshot?.connections === connections && snapshot.connectionChange === startingConnectionChange
          ? { catalog: snapshot.catalog } : {}),
        ...(followUp?.answers ? { answers: followUp.answers } : {}),
        ...(followUp?.note === undefined ? {} : { note: followUp.note }),
        choice: retryChoice ?? runnerChoice,
        operationTitle: t('newApp.auto.suggest'),
        signal: controller.signal,
        onStopReady: (requestStop) => {
          if (abort.current === controller) runStop.current = requestStop;
        },
        onProgress: (progress) => {
          if (abort.current !== controller) return;
          if (progress.kind === 'run') runId = progress.runId;
          if (controller.signal.aborted) return;
          if (progress.kind === 'runner') runner = progress;
          setPhase((current) =>
            current.kind !== 'working'
              ? current
              : progress.kind === 'catalog'
                ? { ...current, counts: progress.counts }
                : progress.kind === 'runner'
                  ? { ...current, runner: progress }
                  : { ...current, running: true },
          );
        },
      });
    })().then((outcome) => {
      if (!mounted.current || abort.current !== controller) return;
      if (outcome.kind === 'stopRefused') {
        // Stop was asked and refused: the Run may still be going. Keep it on screen with the refusal.
        setPhase((current) => (current.kind === 'working' ? { ...current, stop: { refused: outcome.code } } : current));
        return;
      }
      abort.current = null;
      runStop.current = null;
      if (outcome.kind === 'stopped') {
        setPhase({ kind: 'describe' });
        return;
      }
      round.current = {
        scope, description, followUp,
        snapshot: 'catalog' in outcome ? { catalog: outcome.catalog, connections, connectionChange: startingConnectionChange } : snapshot,
      };
      if (outcome.kind === 'recommendations') { lastRecommendations.current = outcome; setChosenCardId(cardId(0)); }
      const settledRunId = (outcome.kind === 'failed' && outcome.stage === 'run' ? outcome.runId : undefined) ?? runId;
      setPhase({ kind: 'settled', outcome, runner, ...(settledRunId ? { runId: settledRunId } : {}) });
    });
  }, [binding, connections, description, params.projectSourceId, params.serverId, resolveSource, retryChoice, runnerChoice]);

  const suggest = React.useCallback(() => runSuggestion(), [runSuggestion]);
  const retry = React.useCallback(() => runSuggestion('retry'), [runSuggestion]);
  const answerQuestions = React.useCallback((answers: Readonly<Record<string, InteractionTransientQuestionAnswerV1>>) =>
    runSuggestion({ answers }), [runSuggestion]);
  const suggestAgain = React.useCallback((note: string) => runSuggestion({ note }), [runSuggestion]);

  // Questions that came with cards are asked first; skipping shows those cards, with no new run (PLAN §4 steps 2 → 3).
  const skipQuestions = React.useCallback(() => setPhase((current) =>
    current.kind === 'settled' ? { ...current, skippedQuestions: true } : current), []);

  const backToDescription = React.useCallback(
    () => setPhase({ kind: 'describe' }),
    [],
  );

  const openMachineSetup = React.useCallback(
    (machineId: string) => {
      if (!params.serverId) return;
      router.pushRetainingCurrent(
        machinePageHref({
          door: 'rail',
          target: { machineId, serverId: params.serverId },
          tab: { id: 'setup' },
        }) as never,
      );
    },
    [params.serverId, router],
  );

  const recommendations = phase.kind === 'settled' && phase.outcome.kind === 'recommendations' ? phase.outcome : null;
  const pendingQuestions = phase.kind === 'settled' && !phase.skippedQuestions ? recommendations?.questions : null;
  // The cards ask for the Account's declared plans only while their step is visible.
  const shown = params.active && !pendingQuestions ? recommendations : null;
  const declaredPlans = useDeclaredTargetPlans(shown?.recommendations ?? null, shown?.catalog ?? null, binding);
  const view = React.useMemo((): NewAppAutoView => {
    if (phase.kind === 'describe') return { kind: 'describe' };
    if (phase.kind === 'working')
      return {
        kind: 'working',
        steps: workingSteps(phase),
        runsOn: phase.runner ? runsOnLine(phase.runner) : null,
        stop: typeof phase.stop === 'object'
          ? { refused: phase.stop.refused, machine: phase.runner?.label ?? null, onRetry: stop }
          : phase.stop,
      };
    const outcome = phase.outcome;
    if (pendingQuestions)
      return { kind: 'questions', questions: pendingQuestions.questions, skippable: true };
    if (outcome.kind === 'recommendations') {
      return {
        kind: 'recommendations',
        source: phase.runner
          ? t('newApp.auto.suggestedBy', { agent: runnerAgentTitle(phase.runner), machine: phase.runner.label })
          : null,
        cards: outcome.recommendations.map((recommendation, index) =>
          presentDeploySuggestionCard(
            recommendation,
            outcome.catalog,
            index,
            <Icon
              name="sparkle"
              size={ICON_SIZE.sm}
              color={theme.colors.text.secondary}
            />,
            declaredPlans,
            <Icon name="desktop" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
          ),
        ),
      };
    }
    if (outcome.kind === 'noAgent') {
      return {
        kind: 'noAgent',
        serverId: params.serverId,
        machines: outcome.machines.map((machine) =>
          presentMachine(machine, openMachineSetup),
        ),
      };
    }
    if (outcome.kind === 'questions') return { kind: 'questions', questions: outcome.questions.questions, skippable: false };
    if (outcome.kind === 'failed') {
      // With Auto, open a usage-limit recovery on the runner that hit the limit so its other routes are available.
      const previousRunner = runnerChoice !== undefined && isLlmTaskRunnerAutoV1(runnerChoice) && outcome.stage === 'run'
        && isUsageLimitedRuntimeIssue(outcome.runError?.runtimeIssueV1 ?? { code: outcome.code }) ? outcome.runner : runnerChoice;
      const machineId = phase.runner?.machineId ?? (outcome.stage === 'setup' ? outcome.machineId : undefined);
      return { kind: 'failed', code: outcome.code, reason: deploySuggestionFailedReason(outcome, phase.runner),
        runner: machineId && params.serverId ? { serverId: params.serverId, machineId,
          primaryTeamId, choice: phase.retryChoice ?? previousRunner, onChange: changeRetryChoice } : null };
    }
    // Why the check dropped each part of the answer, by its typed reason, for Details.
    const reasons = [...new Set([...outcome.dropped, ...outcome.droppedQuestions].map((row) => row.reason))];
    return { kind: 'nothing', code: reasons.length ? reasons.join(', ') : null };
  }, [changeRetryChoice, declaredPlans, openMachineSetup, params.serverId, pendingQuestions, phase, primaryTeamId, runnerChoice, stop, theme.colors.text.secondary]);

  const settled = phase.kind === 'settled' ? phase.outcome : phase.kind === 'working' ? lastRecommendations.current : null;
  const chosen = React.useMemo((): NewAppAutoChosen | null => {
    if (settled?.kind !== 'recommendations' || chosenCardId === null)
      return null;
    const recommendation =
      settled.recommendations[deploySuggestionCardIndex(chosenCardId) ?? -1];
    return recommendation ? { recommendation, catalog: settled.catalog } : null;
  }, [chosenCardId, settled]);
  const adjustChosen = React.useCallback((changes: Partial<Pick<DeploySuggestionRecommendationV1, 'source' | 'targetId' | 'data'>>) => {
    if (!chosen || phase.kind !== 'settled' || phase.outcome.kind !== 'recommendations') return false;
    const source = changes.source ?? chosen.recommendation.source;
    const starter = source.kind === 'starter' ? chosen.catalog.starters.find(item => item.id === source.starterId) : undefined;
    const candidate = { ...chosen.recommendation, ...changes, ...(starter?.deploy ? { stack: starter.deploy } : {}) };
    const checked = validateDeploySuggestionV1({ recommendations: [candidate] }, chosen.catalog);
    const recommendation = checked.recommendations[0];
    if (!recommendation) return false;
    const outcome = { ...phase.outcome, recommendations: phase.outcome.recommendations.map((item, index) =>
      cardId(index) === chosenCardId ? recommendation : item) };
    lastRecommendations.current = outcome;
    setPhase({ ...phase, outcome });
    return true;
  }, [chosen, chosenCardId, phase]);
  const questions = settled?.kind === 'questions' ? settled.questions : pendingQuestions ?? null;

  return {
    description,
    runnerReady: runnerChoice !== undefined,
    setDescription,
    view,
    suggest,
    retry,
    questions,
    answerQuestions,
    skipQuestions,
    suggestAgain,
    adjustChosen,
    stop,
    backToDescription,
    chosenCardId,
    chooseCard: setChosenCardId,
    chosen,
    suggestedBy: view.kind === 'recommendations' && phase.kind === 'settled' && phase.origin === 'session'
      ? t('newApp.auto.suggestedInSession') : null,
  };
}


/** The runner as its owner reports it (Auto's resolved title); an explicit choice is named by the Agent catalog. */
function runnerAgentTitle(runner: Runner): string {
  return runner.agentTitle || agentTargetTitle(runner.agentTargetKey);
}

/** An Agent target key in the Agent catalog's words. */
function agentTargetTitle(agentTargetKey: string): string {
  try {
    const target = parseBackendTargetKeyV2(agentTargetKey);
    if (target.kind === 'agent') return resolveAgentCatalogTitle(target.identity.localId);
  } catch {
    // A key the parser refuses still names the runner; say it as reported.
  }
  return agentTargetKey;
}
const cardId = deploySuggestionCardId;

const connectionKeys = { profile: ['connectedAccountsV4'] } as const;
/**
 * Which accounts the Account has connected and their state, as one comparable value: a connect, a removal, or an
 * account breaking or being reconnected (same identity, new state) changes it.
 */
function connectionsKey(rows: readonly Readonly<{ ref: Parameters<typeof buildQualifiedConnectedAccountLocalSubjectId>[0]; status: string }>[] | undefined): string {
  return (rows ?? []).map(row => `${buildQualifiedConnectedAccountLocalSubjectId(row.ref)}\t${row.status}`).sort().join('\n');
}

/**
 * Where the run runs, as one facts line. Each `·` fact wraps as a unit, so a Machine or model id never breaks inside
 * itself (DESIGN-ACCEPT-4 F2): its spaces and hyphens are the non-breaking ones, as the banner does for a command.
 */
function runsOnLine(runner: Runner): string {
  return keepNewAppFactsTogether(t('newApp.auto.runsOn', {
    machine: runner.label,
    agent: runnerAgentTitle(runner),
  }));
}

function workingSteps(phase: Extract<Phase, { kind: 'working' }>): SetupStep[] {
  const stored = phase.counts !== null;
  const placed = phase.runner !== null;
  return [
    {
      key: 'store',
      state: stored ? 'done' : 'running',
      title: t(
        stored ? 'newApp.auto.stepStore' : 'newApp.auto.stepStoreRunning',
      ),
      ...(phase.counts
        ? {
            detail: t('newApp.auto.storeDetail', {
              starters: phase.counts.starters,
              apps: phase.counts.apps,
            }),
          }
        : {}),
    },
    {
      key: 'where',
      state: placed ? 'done' : stored ? 'running' : 'upcoming',
      title: t(
        placed ? 'newApp.auto.stepWhere' : 'newApp.auto.stepWhereRunning',
      ),
      ...(phase.runner
        ? { detail: t('newApp.auto.online', { names: phase.runner.label }) }
        : {}),
    },
    {
      key: 'suggest',
      state: phase.running ? 'running' : 'upcoming',
      title: t(
        phase.running
          ? 'newApp.auto.stepSuggestRunning'
          : 'newApp.auto.stepSuggest',
      ),
    },
  ];
}

/** Each Machine in the runner owner's words: offline, or the owner's reason, with the Machine's setup as the next step. */
function presentMachine(
  machine: DeploySuggestionUnavailableMachine,
  openSetup: (machineId: string) => void,
): NewAppAutoMachine {
  const base = { machineId: machine.machineId, title: machine.label ?? null, glyph: 'hard-drives' as const };
  // Each reason in the runner owner's words (Settings' runner picker says the same); its next step is the Machine's setup.
  switch (machine.reason) {
    case 'offline':
      return { ...base, attention: true, status: t('status.offline'), action: null };
    case 'home_directory_unavailable':
      return { ...base, attention: false, status: t('newApp.auto.machineUnchecked'), action: null };
    case 'no_ready_agent':
    case 'no_matching_model':
      return { ...base, attention: false,
        status: machine.reason === 'no_matching_model' ? t('newApp.auto.machineNoMatchingModel') : noReadyAgentStatus(machine),
        action: { label: t('machineAgents.setUp'), onPress: () => openSetup(machine.machineId) } };
  }
}

/**
 * No ready agent, named when the runner owner reported one agent that needs signing in or installing ("Claude needs
 * sign-in", the readiness owner's words); several or other reasons stay one plain line (DESIGN-ACCEPT-4 N1).
 */
function noReadyAgentStatus(machine: DeploySuggestionUnavailableMachine): string {
  const named = machine.unavailableAgents.filter((agent) => agent.reason === 'sign_in_required' || agent.reason === 'not_installed');
  const only = named.length === 1 ? named[0]! : null;
  return only
    ? describeAgentReadinessCause({ title: agentTargetTitle(only.agentTargetKey),
        state: only.reason === 'sign_in_required' ? 'needsSignIn' : 'notInstalled' })
    : t('newApp.auto.machineNoReadyAgent');
}

/**
 * Why the suggestion failed, said for where it failed: a Run's cause first, in the run card's words (a usage limit is
 * the limit, with its reset when the usage owner has one), then the Machine and Agent it ran on; anything earlier as
 * Happier not reaching an agent.
 */
export function deploySuggestionFailedReason(outcome: Extract<DeploySuggestionOutcome, { kind: 'failed' }>, runner: Runner | null): string {
    if (outcome.stage === 'setup' && !outcome.runError) return t('newApp.auto.failedSetupBody');
    const run = presentExecutionRunFailureSummary(outcome.runError ?? { code: outcome.code });
    // The cause in words, then where it ran on its own facts line (DESIGN-ACCEPT-4 F1/F2).
    return [[run.summary, run.reset].filter(Boolean).join(' · '), runner ? runsOnLine(runner) : null].filter(Boolean).join('\n');
}
