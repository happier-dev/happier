import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { describeRetention, isDeleteNobodyCarriesOut, keepOffersWake, retentionWakeLabel } from './managedRetentionPresentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Switch } from '@/components/ui/forms/Switch';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { TechnicalDetailsDisclosure, type TechnicalDetailsLine } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { ItemGroupRowPositionBoundary } from '@/components/ui/lists/ItemGroupRowPosition';
import { InlineStatus } from '@/components/ui/status/InlineStatus';
import { t } from '@/text';

import {
  ManagedMachineKeepControl,
  type ManagedMachineKeepControlProps,
} from './ManagedMachineKeepControl';

/**
 * The sections a created machine adds to its page (lab `m-detail`, plans 50s3/52): the live Keep it policy
 * (policy, not launch, so it stays editable), the controller, and the launch it was made with; its current
 * work is the machine page's own work sections. Each takes facts from its owner; none resolves policy or power itself.
 */

/** The rule a session-created machine follows when its session is archived (D23): a read-only summary. */
export type ManagedScopeRule = Readonly<{
  scope: 'session' | 'task';
  summary: string;
  /** The trigger's last outcome says it is waiting for work to finish. */
  waiting?: boolean;
  /** Opens the trigger in the session's Work tab, its one editor. */
  onOpen?: () => void;
}>;

export const ManagedMachinePolicySection = React.memo(
  function ManagedMachinePolicySection(
    props: Readonly<{
      description: string;
      keep: Omit<
        ManagedMachineKeepControlProps,
        'presentation' | 'testID' | 'showLabel'
      >;
      /** Phone: the policy is a summary row that pushes the choice page instead of inline radios. */
      compactSummary?: Readonly<{ summary: string; onPress: () => void }>;
      /** The management authority denied edits; show the current rule without mutation controls. */
      readOnly?: boolean;
      testID: string;
    }>,
  ) {
    const keep = props.keep;
    // Shown as one line, a saved Delete nobody carries out says there what really happens.
    const reality = isDeleteNobodyCarriesOut(keep.policy.retention, keep.leftToItsPerson) ? keep.consequence(keep.policy.retention) : undefined;
    return (
      <ItemGroup
        title={t('managedRetention.keepIt')}
        description={props.compactSummary && !props.readOnly ? undefined : props.description}
      >
        {props.readOnly ? (
          <>
            <Item
              testID={`${props.testID}.whenUnused`}
              title={t('managedRetention.whenUnused')}
              subtitle={[
                keep.finiteOnly ? keep.nativeExpiry : describeRetention(keep.policy.retention, undefined, keep.parking),
                reality,
                keep.unavailableReason,
              ].filter(Boolean).join('\n')}
              subtitleLines={0}
              mode="info"
              showChevron={false}
            />
            {!keep.finiteOnly && keepOffersWake(keep.policy.retention) && keep.canWake !== false ? (
              <Item
                testID={`${props.testID}.wake`}
                title={retentionWakeLabel(keep.leftToItsPerson)}
                detail={t(keep.policy.wakeOnAcceptedMessage ? 'common.on' : 'common.off')}
                mode="info"
                showChevron={false}
              />
            ) : null}
          </>
        ) : props.compactSummary ? (
          <>
            <Item
              testID={`${props.testID}.whenUnused`}
              title={t('managedRetention.whenUnused')}
              subtitle={[props.compactSummary.summary, reality, keep.unavailableReason].filter(Boolean).join('\n')}
              subtitleLines={0}
              onPress={props.compactSummary.onPress}
            />
            {/* Shown read-only (keep.disabled) until the capability owner answers, so its arrival moves nothing. */}
            {!keep.finiteOnly && keepOffersWake(keep.policy.retention) &&
            keep.canWake !== false ? (
              <WakeRow keep={keep} testID={`${props.testID}.wake`} />
            ) : null}
          </>
        ) : (
          <SectionContentRow>
            <ManagedMachineKeepControl
              {...keep}
              presentation="choices"
              testID={`${props.testID}.keep`}
            />
          </SectionContentRow>
        )}
        {(props.readOnly || props.compactSummary) && keep.unavailableDetails?.length ? (
          <TechnicalDetailsDisclosure
            title={t('approvals.technicalDetails')}
            lines={keep.unavailableDetails}
            testID={`${props.testID}.technical-details`}
          />
        ) : null}
      </ItemGroup>
    );
  },
);

function WakeRow(
  props: Readonly<{ keep: ManagedMachinePolicySectionKeep; testID: string }>,
) {
  const { keep } = props;
  return (
    <Item
      testID={props.testID}
      title={retentionWakeLabel(keep.leftToItsPerson)}
      subtitle={keep.costs?.starting}
      showChevron={false}
      rightElement={
        <Switch
          accessibilityLabel={retentionWakeLabel(keep.leftToItsPerson)}
          value={keep.policy.wakeOnAcceptedMessage}
          disabled={keep.disabled}
          onValueChange={async (wake) => {
            await keep.onChange({
              retention: keep.policy.retention,
              wakeOnAcceptedMessage: wake,
            });
          }}
        />
      }
    />
  );
}

type ManagedMachinePolicySectionKeep = Omit<
  ManagedMachineKeepControlProps,
  'presentation' | 'testID' | 'showLabel'
>;

/** The scope rule's summary row in the machine's Session section (D23). */
export const ManagedScopeRuleRow = React.memo(function ManagedScopeRuleRow(
  props: Readonly<{ rule: ManagedScopeRule; testID: string }>,
) {
  const { theme } = useUnistyles();
  const { rule } = props;
  return (
    <Item
      testID={props.testID}
      title={
        rule.scope === 'session'
          ? t('managedRetention.whenSessionArchived')
          : t('managedRetention.whenTaskFinishes')
      }
      subtitle={
        rule.waiting
          ? t('managedRetention.waitingForWork', { summary: rule.summary })
          : rule.summary
      }
      subtitleLeading={
        rule.waiting ? (
          <ActivitySpinner
            size="small"
            accessibilityElementsHidden
            importantForAccessibility="no"
          />
        ) : undefined
      }
      icon={
        <Icon name="archive" size={20} color={theme.colors.text.secondary} />
      }
      onPress={rule.onOpen}
      mode={rule.onOpen ? 'interactive' : 'info'}
      showChevron={Boolean(rule.onOpen)}
    />
  );
});

export type ManagedControllerModel = Readonly<{
  /** `null` while its name is still being read: the row holds its place and no sentence names it yet. */
  name: string | null;
  icon: React.ReactNode;
  online: boolean;
  presence: string;
  /** Cloud: an explicit Move; local: why it can't move. */
  move:
    | Readonly<{ kind: 'movable'; onPress: () => void }>
    | Readonly<{ kind: 'fixed' }>
    | Readonly<{ kind: 'unavailable' }>;
}>;

const PENDING = Object.freeze({ kind: 'loading' } as const);

export const ManagedMachineControllerSection = React.memo(
  function ManagedMachineControllerSection(
    props: Readonly<{
      description?: string;
      controller: ManagedControllerModel;
      testID: string;
    }>,
  ) {
    const { theme } = useUnistyles();
    const { controller } = props;
    return (
      <ItemGroup
        title={t('managedMachines.config.managedFrom')}
        description={
          controller.move.kind === 'fixed'
            ? controller.name === null
              ? t('managedController.fixedLocalUnnamed')
              : t('managedController.fixedLocal', { controller: controller.name })
            : props.description
        }
      >
        {controller.name === null ? (
          <ItemLoadStateRows state={PENDING} rows={1} lines={2} testID={`${props.testID}.pending`} />
        ) : <Item
          testID={props.testID}
          title={controller.name}
          subtitle={<InlineStatus tone={controller.online ? 'success' : 'muted'} label={controller.presence} />}
          icon={controller.icon}
          mode="info"
          showChevron={false}
          rightElement={
            controller.move.kind === 'movable' ? (
              <RoundButton
                testID={`${props.testID}.move`}
                size="small"
                display="secondary"
                title={t('managedController.moveShort')}
                onPress={controller.move.onPress}
              />
            ) : undefined
          }
        />}
      </ItemGroup>
    );
  },
);

export type ManagedControllerCandidate = Readonly<{
  id: string;
  name: string;
  icon: React.ReactNode;
  /** "Can reach Hetzner · Work", "Offline since 08:30", "Can't reach your Hetzner account". */
  subtitle: string;
  technicalDetails?: readonly TechnicalDetailsLine[];
  online: boolean;
  current: boolean;
  reachable: boolean;
  checkable: boolean;
  checked: boolean;
}>;

/** Move management (cloud): only a machine that can reach the same account can take it; nothing fails over. */
export const ManagedControllerMoveList = React.memo(
  function ManagedControllerMoveList(
    props: Readonly<{
      candidates: readonly ManagedControllerCandidate[];
      checkingId?: string | null;
      carriesDeletion?: boolean;
      onCheck: (id: string) => void;
      onMove: (id: string) => void;
      testID: string;
    }>,
  ) {
    const { theme } = useUnistyles();
    return (
      <ItemGroup description={t(props.carriesDeletion ? 'managedController.pendingDeletion' : 'managedController.pending')}>
        {props.candidates.map((candidate) => {
          const movable = candidate.checkable && candidate.reachable;
          const checking = props.checkingId === candidate.id;
          const checkLabel = t(candidate.checked ? 'common.retry' : 'managedMachines.inspect.checkNow');
          return (
            <React.Fragment key={candidate.id}>
              <Item
                testID={`${props.testID}.${candidate.id}`}
                title={candidate.name}
                subtitle={candidate.current
                  ? <InlineStatus tone={candidate.online ? 'success' : 'muted'} label={candidate.subtitle} />
                  : candidate.subtitle}
                icon={candidate.icon}
                titleStyle={
                  !candidate.current && !candidate.checkable
                    ? { color: theme.colors.text.secondary }
                    : undefined
                }
                mode="info"
                showChevron={false}
                accessoryLayout="adaptive"
                rightElement={
                  candidate.checkable ? (
                    <RoundButton
                      testID={`${props.testID}.${candidate.id}.${movable ? 'move' : 'check'}`}
                      size="small"
                      display={movable ? 'default' : 'secondary'}
                      title={movable ? t('managedController.moveHere') : checkLabel}
                      accessibilityLabel={movable ? t('managedController.move', { controller: candidate.name })
                        : `${checkLabel}, ${candidate.name}`}
                      loading={checking}
                      disabled={props.checkingId != null && !checking}
                      onPress={() => movable ? props.onMove(candidate.id) : props.onCheck(candidate.id)}
                    />
                  ) : undefined
                }
              />
              {/* It belongs to the candidate row above it: the small inline toggle, not a section row of its own. */}
              {candidate.technicalDetails?.length ? (
                <ItemGroupRowPositionBoundary>
                  <TechnicalDetailsDisclosure
                    title={t('approvals.technicalDetails')}
                    lines={candidate.technicalDetails}
                    testID={`${props.testID}.${candidate.id}.technical-details`}
                  />
                </ItemGroupRowPositionBoundary>
              ) : null}
            </React.Fragment>
          );
        })}
      </ItemGroup>
    );
  },
);
