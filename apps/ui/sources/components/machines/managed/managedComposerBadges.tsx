import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';

import type { AgentInputStatusBadge } from '@/components/sessions/agentInput/agentInputContracts';
import { AgentInputContentPopover } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import {
  SetupSteps,
  setupStepTestID,
  type SetupStep,
  type SetupStepState,
} from '@/components/ui/setupBlocks/SetupSteps';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { RequesterDisclosureContent, type RequesterDisclosureModel } from './RequesterDisclosure';
import { formatRequesterRunsOn } from './requesterDisclosureNotice';

/**
 * The composer's status badge for a sandbox a Session's first Send creates (lab machine-sandboxes-1115 scene 3) and
 * for a session that runs on someone else's machine (42s2, lab `m-pick S`). Both are ordinary
 * `AgentInputStatusBadge` entries in the composer's own status row; their popovers hold the detail.
 * A one-off machine a draft creates is not a badge: it stands above the composer (`presentNewSessionManagedRun`).
 * The label is the latest stage the creation owner observed; nothing here advances a stage or times one.
 */

export type ManagedProgressModel = Readonly<{
  machineName: string;
  mark: React.ReactNode;
  /** "Mac desktop · macOS Tahoe · on MacBook Pro". */
  launch: string;
  /** Observed stages only, in order. */
  stages: readonly Readonly<{
    id: string;
    label: string;
    state: Extract<SetupStepState, 'done' | 'running' | 'upcoming' | 'failed'>;
    /** A recorded fact at the step's end ("Not joined"). */
    meta?: string;
  }>[];
  failed: boolean;
  /** A native-create/admission failure must not be labelled as an install failure. */
  failureLabel?: string;
  failureTitle?: string;
  /** Cached/unavailable or settled operation observations do not animate as active work. */
  tone?: AgentInputStatusBadge['tone'];
  /** The latest observed stage, worded for the badge ("Installing Happier on mac-vm-2"). */
  label: string;
  message: string;
}>;

export function buildManagedProgressStatusBadge(
  model: ManagedProgressModel,
): AgentInputStatusBadge {
  return {
    key: 'managed-machine-progress',
    label: model.failed
      ? model.failureLabel ?? t('managedMachines.creation.installFailedShort')
      : model.label,
    testID: 'managed-machine-progress-badge',
    accessibilityLabel: model.failed
      ? model.failureTitle ?? t('managedMachines.creation.installFailedTitle', {
          name: model.machineName,
        })
      : model.label,
    accessibilityHint: t('managedMachines.creation.openDetails'),
    // Creation in progress needs nothing from the user: the neutral badge, its spinner the only motion
    // (lab `m-pick-Aprog`). Only an observed failure speaks; a settled or cached observation keeps its tone.
    tone: model.failed
      ? 'warning'
      : isManagedProgressWorking(model) ? 'neutral' : model.tone,
    icon: (tint) =>
      model.failed ? (
        <Icon name="warning" size={14} color={tint} />
      ) : !isManagedProgressWorking(model) ? (
        <Icon name="desktop" size={14} color={tint} />
      ) : (
        <ActivitySpinner
          size="small"
          color={tint}
          accessibilityElementsHidden
          importantForAccessibility="no"
        />
      ),
    renderPopover: ({ open, anchorRef, onRequestClose }) => (
      <AgentInputContentPopover
        open={open}
        anchorRef={anchorRef}
        onRequestClose={onRequestClose}
        maxWidthCap={380}
        // A phone opens the same stages anchored above the badge, spanning the screen (owner R2).
        testID="managed-machine-progress-popover"
        content={() => <ManagedProgressPopoverContent model={model} />}
      />
    ),
  };
}

/** Creation the owner still observes as live work (no tone, or `active`); anything else has settled. */
function isManagedProgressWorking(model: ManagedProgressModel): boolean {
  return model.tone === undefined || model.tone === 'active';
}

export const ManagedProgressPopoverContent = React.memo(
  function ManagedProgressPopoverContent(
    props: Readonly<{ model: ManagedProgressModel }>,
  ) {
    const { model } = props;
    const steps = React.useMemo(
      (): SetupStep[] =>
        model.stages.map((stage) => ({
          key: stage.id,
          title: stage.label,
          state: stage.state,
          ...(stage.meta ? { meta: stage.meta } : {}),
          testID: setupStepTestID('managed-machine-progress-step', stage.id, stage.state),
        })),
      [model.stages],
    );
    return (
      <View style={styles.popover}>
        <View style={styles.head}>
          {model.mark ? <View style={styles.mark}>{model.mark}</View> : null}
          <Text style={styles.title} numberOfLines={2}>
            {model.failed
              ? model.failureTitle ?? t('managedMachines.creation.installFailedTitle', {
                  name: model.machineName,
                })
              : t('managedMachines.creation.creating', {
                  name: model.machineName,
                })}
          </Text>
        </View>
        {model.launch ? <Text style={styles.quiet}>{model.launch}</Text> : null}
        <SetupSteps
          testID="managed-machine-progress-steps"
          variant="compact"
          steps={steps}
        />
        <Text style={styles.body} accessibilityLiveRegion="polite">
          {model.message}
        </Text>
      </View>
    );
  },
);

/** "Runs on Ben's build-01": whose machine it is, how the sign-in lands, who can see the files. */
export function buildRequesterDisclosureStatusBadge(
  model: RequesterDisclosureModel,
): AgentInputStatusBadge {
  const label = formatRequesterRunsOn(model.owner, model.machine);
  return {
    key: 'machine-requester-disclosure',
    label,
    labelNumberOfLines: 0,
    testID: 'machine-requester-disclosure-badge',
    accessibilityLabel: label,
    tone: 'neutral',
    icon: (tint) => <Icon name="users" size={14} color={tint} />,
    renderPopover: ({ open, anchorRef, onRequestClose }) => (
      <AgentInputContentPopover
        open={open}
        anchorRef={anchorRef}
        onRequestClose={onRequestClose}
        maxWidthCap={360}
        testID="machine-requester-disclosure-popover"
        content={() => <RequesterDisclosureContent model={model} />}
      />
    ),
  };
}

const rowDescription = happierPageTextMetrics('rowDescription');

const styles = StyleSheet.create((theme) => ({
  popover: {
    padding: 14,
    gap: theme.space.s8,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
  },
  mark: {
    width: 16,
    alignItems: 'center',
  },
  title: {
    ...Typography.default('semiBold'),
    ...happierPageTextMetrics('rowTitle'),
    color: theme.colors.text.primary,
    flex: 1,
  },
  quiet: {
    ...Typography.default(),
    ...happierPageTextMetrics('meta'),
    color: theme.colors.text.secondary,
  },
  body: {
    ...Typography.default(),
    ...rowDescription,
    color: theme.colors.text.secondary,
  },
}));
