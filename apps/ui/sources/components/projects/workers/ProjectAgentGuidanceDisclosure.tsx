import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import {
  formatProjectComputeAgentGuidanceV1,
  PROJECT_SCRIPT_RUN_CLI_COMMAND,
} from '@happier-dev/protocol/workspaces/projectAgentGuidanceV1';
import { resolveProjectExecutionChoiceV1, type ProjectExecutionChoiceResolutionV1, type ProjectExecutionChoiceV1, type WorkerDestinationV1 } from '@happier-dev/protocol/workspaces/projectWorkerPreferencesV1';

import {
  readProjectSetupAgentGuidance,
  type ProjectSetupAgentGuidance,
} from '@/components/projects/projectSetup/projectSetupAuthoring';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';
import { describeMachineDestinationWorkerFacts } from '@/components/sessions/new/components/machineSelection/buildMachineDestinationModel';
import { useWorkerDestinationLabel } from './useWorkerDestinationLabel';

/** The command agents run a Project script with, shared by the guide and the Scripts page's Agents sentence. */
export const PROJECT_SCRIPT_RUN_COMMAND = PROJECT_SCRIPT_RUN_CLI_COMMAND;

export type ProjectAgentGuidanceLabels = Readonly<{
  destinationName?: string | null;
  machineNames?: Readonly<Record<string, string | null | undefined>>;
}>;

/**
 * The read-only facts as agents receive them, in reading order (lab `s-agent` GUIDE): renders the
 * single canonical `formatProjectComputeAgentGuidanceV1` prompt block when portable scripts or
 * compute workers are configured, accompanied only by non-duplicated UI advisory details (primary
 * scripts, services, policy/override summary, and unavailable/refusal states).
 */
export function describeProjectAgentGuidance(
  guidance: ProjectSetupAgentGuidance,
  project: string,
  labels?: ProjectAgentGuidanceLabels,
): string {
  const scripts = guidance.scripts ?? [];
  const portable = scripts
    .filter((script) => script.execution === 'portable')
    .map((script) => script.name);
  const primary = scripts
    .filter((script) => script.execution !== 'portable')
    .map((script) => script.name);
  const preferences = guidance.workerPreferences;
  const readyPreference = 'status' in preferences && preferences.status === 'ready'
    ? preferences.preference
    : null;
  const configuredDestination = readyPreference?.destination
    ?? (guidance.destination && 'configured' in guidance.destination ? guidance.destination.configured : undefined);
  const resolvedDestinationName = labels?.destinationName?.trim() || null;
  const resolveMachineName = (machineId: string): string => {
    const named = labels?.machineNames?.[machineId]?.trim();
    if (named) return named;
    if (configuredDestination?.kind === 'machine' && configuredDestination.machineId === machineId && resolvedDestinationName) {
      return resolvedDestinationName;
    }
    return machineId;
  };
  const destinationLabel = (destination: WorkerDestinationV1) => {
    if (destination.kind === 'machine') return resolveMachineName(destination.machineId);
    const poolName = configuredDestination?.kind === 'pool'
      && configuredDestination.poolId === destination.poolId
      && resolvedDestinationName
      ? resolvedDestinationName
      : destination.poolId;
    return t(destination.selection === 'ask' ? 'projectWorkers.poolAsk' : 'projectWorkers.poolAutomatic', { pool: poolName });
  };
  const resolutionLabel = (resolution: ProjectExecutionChoiceResolutionV1) => {
    if (resolution.status === 'resolved') return resolution.choice.kind === 'primary'
      ? t('projectWorkers.primary') : destinationLabel(resolution.choice.destination);
    switch (resolution.reason) {
      case 'ad_hoc_disabled': return t('projectWorkers.guideAdHocOff');
      case 'preferences_unavailable': return t('projectWorkers.policyUnavailable');
      case 'destination_missing': return t('projectWorkers.destinationMissing');
      case 'primary_only': return t('projectWorkers.primaryOnly');
      case 'override_requires_review': return t('projectWorkers.changed');
    }
  };

  let workerSummary: string | null = null;
  const observationDetailLines: string[] = [];
  const destination = guidance.destination;
  if (destination && 'configured' in destination && destination.configured && destination.observation) {
    const observation = destination.observation;
    if ('eligible' in observation) {
      const facts = describeMachineDestinationWorkerFacts(observation.eligible
        ? { eligible: true, worker: observation }
        : { eligible: false, reason: 'worker_refused', worker: observation });
      if (facts) workerSummary = facts;
      if (!observation.eligible) {
        if (observation.explanation === 'not_accepting') observationDetailLines.push(t('projectWorkers.notAcceptingDetail'));
        else if (observation.explanation === 'worker_copy_missing') observationDetailLines.push(t('projectWorkers.setUpCopy', {
          machine: observation.workerCopy?.targetMachineId
            ? resolveMachineName(observation.workerCopy.targetMachineId)
            : destinationLabel(destination.configured),
        }));
        else observationDetailLines.push(t('common.retry'));
      }
    } else if ('kind' in observation) {
      workerSummary = observation.kind === 'resolved'
        ? `${t('projectWorkers.destination')}: ${resolveMachineName(observation.machineId)}`
        : t(observation.kind === 'start_preset' || (observation.kind === 'unavailable'
          && (observation.reason === 'empty' || observation.reason === 'no_available_machine'))
          ? 'projectWorkers.empty' : 'projectWorkers.statusUnavailable');
      if (observation.kind !== 'resolved') observationDetailLines.push(t('projectWorkers.emptyDetail'));
    } else {
      workerSummary = t('projectWorkers.statusUnavailable');
      observationDetailLines.push(t('common.retry'));
    }
  }

  const canonicalGuidance = formatProjectComputeAgentGuidanceV1({
    workspace: guidance.sourceWorkspace,
    portableScripts: portable.map((name) => ({ name })),
    workerPreferences: readyPreference
      ? {
          enabled: readyPreference.enabled,
          allowAdHoc: readyPreference.allowAdHoc,
          ...(readyPreference.destination ? { destinationLabel: destinationLabel(readyPreference.destination) } : {}),
          unavailable: readyPreference.unavailable,
        }
      : { enabled: false, allowAdHoc: false },
    ...(workerSummary ? { workerSummary } : {}),
  });

  const policyLines: string[] = [];
  if (readyPreference) {
    const fallback = readyPreference.unavailable;
    policyLines.push(`${t('projectWorkers.whenUnavailable')}: ${t(fallback === 'primary'
      ? 'projectWorkers.fallbackPrimary' : fallback === 'fail' ? 'projectWorkers.fallbackFail' : 'projectWorkers.fallbackAsk')}`);
  } else {
    policyLines.push(t('projectWorkers.policyUnavailable'));
    policyLines.push('status' in preferences && preferences.status === 'locked'
      ? t('projectWorkers.settingsLocked') : t('common.retry'));
  }

  // The workspace default is independent of declaration policy and named overrides.
  const overrides = readyPreference ? readyPreference.scriptOverrides : {};
  const isOverridden = (name: string) => Object.hasOwn(overrides, name);
  const workspaceDefault = readyPreference
    ? resolveProjectExecutionChoiceV1({ execution: 'portable', preference: { status: 'ready', value: readyPreference } })
    : null;
  const scriptTargetLines = [
    ...(workspaceDefault ? [t('projectWorkers.defaultSummary', { destination: resolutionLabel(workspaceDefault) })] : []),
    ...scripts.filter(script => isOverridden(script.name))
      .map(script => `${script.name}: ${resolutionLabel(script.resolution)}`),
  ];

  const adHoc = guidance.adHoc.resolution;
  const adHocAdvisoryLines = adHoc.status === 'resolved'
    ? (canonicalGuidance ? [] : [`${t('projectWorkers.guideAdHocLabel')}: ${t('projectWorkers.guideAdHocOn')}`])
    : [`${t('projectWorkers.guideAdHocLabel')}: ${resolutionLabel(adHoc)}`];

  return [
    `# ${t('projectWorkers.guideHeader', { project })}`,
    ...(canonicalGuidance ? [canonicalGuidance.promptBlock] : []),
    ...(primary.length > 0
      ? [`${primary.join(', ')}  ${t('projectWorkers.guidePrimary')}`]
      : []),
    ...(guidance.scripts === null ? [t('projectWorkers.guideUnavailable'), t('common.retry')]
      : scripts.length === 0 ? [t('projectWorkers.guideNoScripts')] : []),
    ...((guidance.services?.length ?? 0) > 0
      ? [`${t('projects.pages.services')}: ${guidance.services!.map(service => service.name).join(', ')}`]
      : []),
    ...scriptTargetLines,
    ...(!canonicalGuidance && workerSummary ? [workerSummary] : []),
    ...observationDetailLines,
    ...policyLines,
    ...adHocAdvisoryLines,
  ].join('\n');
}

type GuidanceRead =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'ready'; guidance: ProjectSetupAgentGuidance }>
  | Readonly<{ kind: 'unavailable' }>;

/**
 * Mounted only while the disclosure is expanded so label subscriptions never run while collapsed.
 */
function ProjectAgentGuidanceBody(
  props: Readonly<{
    testID: string;
    workspace: WorkspaceAddressV1;
    guidance: ProjectSetupAgentGuidance;
    project: string;
  }>,
) {
  const configuredDestination = 'status' in props.guidance.workerPreferences && props.guidance.workerPreferences.status === 'ready'
    ? props.guidance.workerPreferences.preference.destination
    : props.guidance.destination && 'configured' in props.guidance.destination
      ? props.guidance.destination.configured
      : undefined;
  const choice: ProjectExecutionChoiceV1 | null = configuredDestination
    ? { kind: 'workers', destination: configuredDestination }
    : null;
  const destinationLabel = useWorkerDestinationLabel(
    props.workspace.serverId,
    choice,
    props.workspace.machineId,
  );
  const observation = props.guidance.destination && 'observation' in props.guidance.destination
    ? props.guidance.destination.observation
    : null;
  const observedMachineId = observation && 'kind' in observation && observation.kind === 'resolved'
    ? observation.machineId
    : observation && 'eligible' in observation && !observation.eligible && observation.workerCopy?.targetMachineId
      ? observation.workerCopy.targetMachineId
      : '';
  const observedMachineName = useServerScopedMachineLabel(
    props.workspace.serverId,
    observedMachineId || null,
  );
  const text = React.useMemo(
    () =>
      describeProjectAgentGuidance(props.guidance, props.project, {
        destinationName: destinationLabel.name,
        ...(observedMachineId && observedMachineName
          ? { machineNames: { [observedMachineId]: observedMachineName } }
          : {}),
      }),
    [destinationLabel.name, observedMachineId, observedMachineName, props.guidance, props.project],
  );
  return (
    <View testID={`${props.testID}.text`} style={styles.block}>
      <CodeBlockView code={text} showHeaderRow={false} wrap showCopyButton />
    </View>
  );
}

/**
 * "What agents are told" (R3b-07): a disclosure on Scripts › Agents that demand-reads the factual
 * owner (`readProjectSetupAgentGuidance`) only while open, and re-reads when the project file or the
 * checkout's worker preferences change (`factsKey`).
 */
export function ProjectAgentGuidanceDisclosure(
  props: Readonly<{
    testID: string;
    workspace: WorkspaceAddressV1;
    /** Identity of the facts it is generated from (definition basis + observed preference revision). */
    factsKey: string;
    showDivider?: boolean;
  }>,
) {
  const [expanded, setExpanded] = React.useState(false);
  const [read, setRead] = React.useState<Readonly<{
    key: string;
    value: GuidanceRead;
  }> | null>(null);
  const project =
    props.workspace.rootPath.split(/[\\/]/).filter(Boolean).pop() ??
    props.workspace.rootPath;
  const key = JSON.stringify([
    props.factsKey,
    props.workspace.serverId,
    props.workspace.workspaceId,
  ]);

  React.useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    setRead((current) =>
      current?.key === key ? current : { key, value: { kind: 'loading' } },
    );
    void readProjectSetupAgentGuidance({
      workspace: props.workspace,
      page: 'scripts',
      signal: controller.signal,
    }).then(
      (result) => {
        if (controller.signal.aborted) return;
        setRead({
          key,
          value:
            result.kind === 'ready'
              ? {
                  kind: 'ready',
                  guidance: result.guidance,
                }
              : { kind: 'unavailable' },
        });
      },
      () => {
        if (!controller.signal.aborted)
          setRead({ key, value: { kind: 'unavailable' } });
      },
    );
    return () => controller.abort();
    // The workspace fields are part of `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, key, project]);

  const value = read?.key === key ? read.value : { kind: 'loading' as const };
  return (
    <ExpandableItem
      testID={props.testID}
      expanded={expanded}
      onExpandedChange={setExpanded}
      showDivider={props.showDivider}
      header={({ headerProps }) => (
        <Item
          {...(headerProps as Readonly<Record<string, unknown>>)}
          title={t('projectWorkers.guideTitle')}
          subtitle={t('projectWorkers.guideDetail')}
        />
      )}
    >
      {!expanded ? null : value.kind === 'ready' ? (
        <ProjectAgentGuidanceBody
          testID={props.testID}
          workspace={props.workspace}
          guidance={value.guidance}
          project={project}
        />
      ) : (
        <SurfaceStateCard
          size="line"
          testID={`${props.testID}.state`}
          kind={value.kind === 'loading' ? 'loading' : 'unavailable'}
          title={
            value.kind === 'loading'
              ? t('common.loading')
              : t('projectWorkers.guideUnavailable')
          }
        />
      )}
    </ExpandableItem>
  );
}

const styles = StyleSheet.create(() => ({
  block: { marginHorizontal: 16, marginBottom: 12 },
}));
