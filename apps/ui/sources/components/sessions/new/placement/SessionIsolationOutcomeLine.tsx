import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { SessionProjectFilesSourceV1, SessionProjectFilesV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';

import type { SessionRetainedCopyFactV1 } from '@happier-dev/protocol/sessions/creation/sessionRetainedCopyV1';

import { resolveNewSessionOutcomeSlotStyle } from '@/components/sessions/agentInput/components/agentInputChromeStyles';
import { useMachinePreset } from '@/components/settings/machines/managed/useMachinePresets';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { ManagedPresetMark } from '@/components/settings/machines/managed/useManagedProvisionerPresentation';
import { Text } from '@/components/ui/text/Text';
import { HAPPIER_SEGMENTED_METRICS } from '@happier-dev/plugin-ui/presentation';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { NewSessionLaunchApprovalNotice } from '../components/NewSessionLaunchApprovalNotice';
import { bringsProjectFiles, ProjectFilesOutcomeChoice } from './ProjectFilesOutcomeChoice';
import { RemoteWorkspaceAgentChoice } from './RemoteWorkspaceAgentChoice';
import { RemoteWorkspaceProviderMark } from './RemoteWorkspaceProviderMark';
import { describeRetainedCopy } from './remoteWorkspacePlacementPresentation';
import type { SessionIsolationOutcome } from './sessionIsolationOutcome';

export function SessionIsolationOutcomeLine(
  props: Readonly<{
    serverId: string | null;
    outcome: SessionIsolationOutcome;
    /** Bottom-anchored composers keep one meta line of clearance as the outcome changes. */
    reserveSpace?: boolean;
    onOverrideChange?: (value: 'directly' | undefined) => void;
    projectFiles?: Readonly<{
      /** The folder whose files go in; absent before one is chosen. */
      source: SessionProjectFilesSourceV1 | undefined;
      override: SessionProjectFilesV1 | undefined;
      onChange: (value: SessionProjectFilesV1 | undefined) => void;
    }>;
    testID?: string;
  }>,
): React.ReactElement | null {
  const { outcome } = props;
  const content = outcome.speaks ? (
    <>
      <SessionIsolationOutcomeContent {...props} outcome={outcome} />
      {outcome.copy ? <OutcomeRow testID={`${props.testID ?? 'session-isolation-outcome'}.copy`}
        glyph={outcome.copy.glyph} text={outcome.copy.text} link={null} /> : null}
      {outcome.kind === 'remote' && outcome.existingCopy
        ? <ExistingCopyRow testID={props.testID ?? 'session-isolation-outcome'} fact={outcome.existingCopy.fact} /> : null}
    </>
  ) : null;
  // Keep the Agent choice's clearance reserved for remote workspaces.
  const remote = outcome.speaks && (outcome.copy || outcome.kind === 'remote'
    || ((outcome.kind === 'offline' || outcome.kind === 'absent') && outcome.inRemoteWorkspace === true));
  return props.reserveSpace
    ? <View testID="session-isolation-outcome-slot" style={[styles.slot, remote ? styles.slotWithControl : null]}>{content}</View>
    : content;
}

/** The answer comes after the first paint: the longest sentence holds its place unseen, so the composer never moves. */
function ExistingCopyRow(props: Readonly<{ testID: string; fact: SessionRetainedCopyFactV1 | null }>) {
  return (
    <View>
      <View style={styles.placeholder} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <OutcomeRow testID={`${props.testID}.place-for-copy`} glyph="copy" text={describeRetainedCopy({ localChangeCount: 999 })} link={null} />
      </View>
      {props.fact === null ? null : (
        <View style={styles.overPlaceholder}>
          <OutcomeRow testID={`${props.testID}.existing-copy`} glyph="copy" text={describeRetainedCopy(props.fact)} link={null} />
        </View>
      )}
    </View>
  );
}

function SessionIsolationOutcomeContent(props: Omit<React.ComponentProps<typeof SessionIsolationOutcomeLine>, 'outcome'> & Readonly<{
  outcome: Extract<SessionIsolationOutcome, { speaks: true }>;
}>): React.ReactElement {
  const { outcome } = props;
  const testID = props.testID ?? 'session-isolation-outcome';
  const presetId = outcome.kind === 'sandbox' || outcome.kind === 'newMachine' ? outcome.presetId : undefined;
  const presetServerId = presetId ? props.serverId ?? '' : '';
  const { state: { value: preset } } = useMachinePreset(presetServerId, presetId ?? '');
  if (outcome.kind === 'approval') return <NewSessionLaunchApprovalNotice approval={outcome.approval} presentation="line" />;
  if (outcome.kind === 'absent') return <OutcomeRow testID={testID} glyph="cloud-slash" text={outcome.text} link={null} />;
  if (outcome.kind === 'remote') {
    const { remote, description } = outcome;
    const mark = remote.placement === 'in_place' && !remote.isSsh && remote.providerPluginId
      ? <RemoteWorkspaceProviderMark pluginId={remote.providerPluginId} size={OUTCOME_MARK_SIZE} fallbackGlyph={description.glyph} />
      : undefined;
    const agentChoice = remote.placement === 'in_place' && remote.onSelectAgent ? (
      <RemoteWorkspaceAgentChoice testID={`${testID}.agent`} controllerName={remote.controllerName}
        agent={remote.agent} onSelect={remote.onSelectAgent} controllerAgent={remote.controllerAgent ?? 'unknown'} />
    ) : undefined;
    return <OutcomeRow testID={testID} glyph={description.glyph} mark={mark} lead={agentChoice} wrapsAfterLead
      text={description.text} holdsPlaceFor={outcome.existingCopy?.otherOutcome} link={null} />;
  }
  const sandboxRow = (projectFiles: typeof props.projectFiles, text: (syncsBothWays: boolean) => string,
    link: Readonly<{ label: string; onPress: () => void }> | null) => {
    const effective = projectFiles ? projectFiles.override ?? preset?.projectFiles : undefined;
    return (
      <OutcomeRow
        testID={testID}
        lead={projectFiles ? (
          <ProjectFilesOutcomeChoice
            testID={`${testID}.project-files`}
            source={projectFiles.source}
            presetDefault={preset?.projectFiles}
            override={projectFiles.override}
            onChange={projectFiles.onChange}
            preset={preset && props.serverId ? { serverId: props.serverId, id: preset.id, name: preset.name } : null}
          />
        ) : undefined}
        // The sandbox's own mark, as the Isolation page draws it; a preset not read yet takes the generic one.
        mark={preset && props.serverId ? <ManagedPresetMark serverId={props.serverId} preset={preset} size={OUTCOME_MARK_SIZE} /> : undefined}
        glyph="cube"
        text={text(effective?.kind === 'sync' && effective.mode === 'keep_both_in_sync')}
        link={link}
      />
    );
  };
  const bringsFiles = props.projectFiles !== undefined
    && bringsProjectFiles(props.projectFiles.source, props.projectFiles.override ?? preset?.projectFiles);
  const name = preset?.name ?? t('machineDetailPage.isolation.summary.unnamed');
  switch (outcome.kind) {
    case 'agentEnvironment':
      return <OutcomeRow testID={testID} glyph="cloud" link={null} text={outcome.text} />;
    case 'newMachine':
      return sandboxRow(props.projectFiles, (both) => t(both || props.projectFiles && !bringsFiles ? 'machineDetailPage.projectFiles.withNew'
        // Made in a Workflow's review, a preset carries the Workflow's name, not a kind of machine.
        : 'machineDetailPage.projectFiles.intoNew', { name: preset?.workflowRunEndEffect ? undefined : preset?.name ?? outcome.name }), null);
    case 'offline':
      return <OutcomeRow testID={testID} glyph="cloud-slash" text={outcome.text} link={null} />;
    case 'refused':
      return <OutcomeRow testID={testID} glyph="warning" warning text={outcome.text} link={null} />;
    case 'directOnce':
      return <OutcomeRow testID={testID} glyph="desktop"
        text={t('machineDetailPage.isolation.outcome.directlyOnce', { machine: outcome.machine })}
        link={props.onOverrideChange ? {
          label: t('machineDetailPage.isolation.outcome.useSandbox'),
          onPress: () => props.onOverrideChange?.(undefined),
        } : null} />;
    case 'unavailable':
      return <OutcomeRow testID={testID} glyph="warning" warning
        text={outcome.reason === 'machine_isolation_sandbox_unavailable'
          ? t('machineDetailPage.isolation.outcome.unavailable', { machine: outcome.machine })
          : outcome.reason === 'invalid' ? t('machineDetailPage.isolation.invalid')
            : t('machineDetailPage.isolation.unreadable', { machine: outcome.machine })}
        link={null} />;
    case 'worktree':
      return <OutcomeRow testID={testID} glyph="git-branch" link={null} text={`${t(outcome.worktree.kind === 'new'
        ? 'newSession.checkout.newWorktree' : 'newSession.checkout.existingWorktree')} · ${outcome.worktree.name}`} />;
  }
  const { fresh, machine } = outcome;
  // On the person's own Machine the folder field names where the work runs, so a start that copies nothing only says where.
  const projectFiles = !outcome.copy && (bringsFiles || props.projectFiles?.override?.kind === 'none') ? props.projectFiles : undefined;
  return sandboxRow(projectFiles, (both) => projectFiles
    ? t(fresh ? (both ? 'machineDetailPage.projectFiles.withFresh' : 'machineDetailPage.projectFiles.intoFresh')
      : (both ? 'machineDetailPage.projectFiles.withKept' : 'machineDetailPage.projectFiles.intoKept'), { name, machine })
    : t(fresh ? 'machineDetailPage.isolation.outcome.fresh' : 'machineDetailPage.isolation.outcome.kept', { name, machine }),
  props.onOverrideChange
    ? {
        label: t('machineDetailPage.isolation.outcome.runDirectlyOnce'),
        onPress: () => props.onOverrideChange?.('directly'),
      }
    : null);
}

/** The compact segmented track the Agent choice draws, from the segmented geometry owner. */
const COMPACT_SEGMENTED_TRACK_PX = HAPPIER_SEGMENTED_METRICS.trackPaddingPx * 2
  + HAPPIER_SEGMENTED_METRICS.segmentPaddingVerticalPx.compact * 2 + HAPPIER_SEGMENTED_METRICS.labelSlotPx.compact;

/** The meta line's mark: one step under the row mark, the size of the line's own glyphs. */
const OUTCOME_MARK_SIZE = 14;

/**
 * The composer's outcome line anatomy (lab sbx-outcome): one quiet meta sentence under the composer saying what
 * Send will do, with its mark and an optional link. Shared by the isolation outcome and bulk compose.
 */
export function OutcomeRow(
  props: Readonly<{
    testID: string;
    text: React.ReactNode;
    /** A control that reads as the sentence's first words (the Project files verb phrase). */
    lead?: React.ReactNode;
    /**
     * The sentence after the lead is the consequence itself (the Agent choice): it always takes its own line under
     * the control and wraps there, so switching the choice never moves it beside or under the control.
     */
    wrapsAfterLead?: boolean;
    /** What the sentence may still become: the taller of the two keeps the line's height, so a late answer moves nothing. */
    holdsPlaceFor?: string;
    glyph: IconName;
    mark?: React.ReactNode;
    warning?: boolean;
    link: Readonly<{ label: string; onPress: () => void }> | null;
  }>,
) {
  const { theme } = useUnistyles();
  const holds = props.holdsPlaceFor !== undefined;
  return (
    <View
      testID={props.testID}
      style={styles.row}
      accessibilityLiveRegion="polite"
    >
      <View style={styles.mark} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {props.mark ?? <Icon name={props.glyph} size={OUTCOME_MARK_SIZE}
          color={props.warning ? theme.colors.state.warning.foreground : theme.colors.text.secondary} />}
      </View>
      {/* The mark keeps its column; the sentence wraps in its own column and the link keeps the line's end (lab
          sbx-outcome: sentence left, action right, on a phone too), so a narrow field (a workflow's Machine) never
          drops the sentence under a lone mark or the action onto a line of its own. */}
      <View style={styles.body}>
        <View style={[styles.sentence, holds ? styles.sentenceHolding : null]}>
          {props.lead}
          {/* After a verb phrase the sentence keeps one line (lab sbx-outcome phone). Alone it wraps whole: a status
              sentence (an offline Machine's) is never cut mid-sentence (WF-ACCEPT-1118B item 7). */}
          <Text style={[props.warning ? styles.warning : styles.text, props.lead && props.wrapsAfterLead ? styles.ownLine : null,
            holds ? styles.holding : null]}
            {...(props.lead && !props.wrapsAfterLead ? { numberOfLines: 1 } : {})}
            {...(typeof props.text === 'string' ? { accessibilityLabel: props.text } : {})}>
            {props.text}
          </Text>
          {holds ? <Text style={[styles.text, styles.holding, styles.held]} aria-hidden accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants">{props.holdsPlaceFor}</Text> : null}
        </View>
        {props.link ? (
          <View style={styles.link}>
            <TextLinkButton
              testID={`${props.testID}.link`}
              label={props.link.label}
              onPress={props.link.onPress}
              tone="quiet"
              size="meta"
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  slot: resolveNewSessionOutcomeSlotStyle(theme),
  slotWithControl: { minHeight: COMPACT_SEGMENTED_TRACK_PX + theme.space.s8 },
  placeholder: { opacity: 0 },
  overPlaceholder: { position: 'absolute', top: 0, left: 0, right: 0 },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    columnGap: theme.space.s8,
    marginTop: theme.space.s8,
  },
  body: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'flex-start',
    columnGap: theme.space.s8,
  },
  // The sentence takes what the link leaves and wraps; the link is one line (the shared link never wraps), so it
  // keeps its words whole at the line's end.
  sentence: {
    flexShrink: 1,
    minWidth: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: theme.space.s8,
    rowGap: theme.space.s2,
  },
  link: { flexShrink: 0 },
  mark: { height: Typography.variant('meta').lineHeight, justifyContent: 'center' },
  // A folder path has no spaces to wrap at: without the maximum it widens the line past a phone's edge.
  text: { ...Typography.variant('meta'), color: theme.colors.text.secondary, flexShrink: 1, maxWidth: '100%' },
  ownLine: { flexBasis: '100%' },
  // Both sentences lie on the same line box, one over the other, and the taller one sets its height.
  sentenceHolding: { flexGrow: 1, flexBasis: 0, flexWrap: 'nowrap', alignItems: 'flex-start', columnGap: 0 },
  holding: { width: '100%', flexShrink: 0 },
  held: { marginStart: '-100%', opacity: 0 },
  warning: {
    ...Typography.variant('meta'),
    color: theme.colors.state.warning.textForeground,
  },
}));
