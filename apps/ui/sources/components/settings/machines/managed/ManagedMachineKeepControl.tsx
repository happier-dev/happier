import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierChoiceField,
  HappierField,
  HappierPressable,
  HappierRadioChoiceList,
  happierPageTextMetrics,
  resolveHappierFutureLocalDateTime,
  toHappierLocalDateTimeDraft,
  type HappierLocalDateTimeDraft,
} from '@happier-dev/plugin-ui/presentation';
import type { MachineRetentionPolicyV1 } from '@happier-dev/protocol/account/settings/machineRetentionDefaultsV1';
import type { RetentionV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { isMachineRetainedWakeEligibleV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { ManagedFlowSwitchLine } from './ManagedFlowSwitchLine';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { LocalDateTimeEditor } from '@/components/ui/dateTime/LocalDateTimeEditor';
import { Switch } from '@/components/ui/forms/Switch';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { TechnicalDetailsDisclosure, type TechnicalDetailsLine } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { ItemGroupRowPositionBoundary } from '@/components/ui/lists/ItemGroupRowPosition';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import {
  buildRetentionChoices,
  buildRetentionKindChoices,
  describeDefaultPolicy,
  describeRetention,
  describeFiniteRetention,
  isDeleteNobodyCarriesOut,
  keepOffersWake,
  retentionChoiceId,
  retentionWakeLabel,
  type RetentionEffect,
  type RetentionParking,
} from './managedRetentionPresentation';

export type ManagedMachineKeepControlProps = Readonly<{
  /** The effective policy: an explicit choice, or the inherited default it shows. */
  policy: MachineRetentionPolicyV1;
  /** The next policy up the chain; unavailable parent facts leave Reset disabled. */
  defaultPolicy?: MachineRetentionPolicyV1;
  /** True while nothing is chosen here, so the default applies and there is nothing to reset. */
  inherited: boolean;
  /**
   * `field`: a When unused select and the wake switch as page rows (Machine defaults, phone pages).
   * `choices`: three quiet radios with the consequence beneath (the configurator receipt, a machine's
   * Keep it section).
   * `flow`: a flow step's "Keep it" field with its consequence under the box (lab machine-pick-1204 o-2); the wake
   * switch is its own line on the step, {@link ManagedMachineKeepWake}.
   */
  presentation: 'field' | 'choices' | 'flow';
  /** The effects this provider can carry out; an unsupported one is never offered. */
  effects?: readonly RetentionEffect[];
  /** Nobody deletes it, and only its person's devices start it again (`isLeftToItsPerson`). */
  leftToItsPerson?: boolean;
  /** How this provider parks for Stop, so a suspend reads as Suspend. Defaults (no provider) say Stop. */
  parking?: RetentionParking;
  /** What the selected choice does, in the provider's billing words; `field` shows one line for the category. */
  consequence: (retention: RetentionV1) => string;
  /** False when the provider cannot start the same machine again, so wake is not offered. About the provider, never the current rule. */
  canWake?: boolean;
  /**
   * The provider's own rates, already said (`describeKeepCosts`): Always on's cost in its row, and what a
   * start bills under the input-wake switch. Absent where no price is known; nothing is guessed.
   */
  costs?: Readonly<{ alwaysOn?: string; starting?: string }>;
  /** The declared native resource cannot stop and keep the same allocation. */
  finiteOnly?: boolean;
  /** A live detail cannot offer policy edits until its current native capability owner qualifies it. */
  capabilitiesAvailable?: boolean;
  /** Why the policy cannot be edited yet, when its owner knows (the controller is offline). */
  unavailableReason?: string;
  unavailableDetails?: readonly TechnicalDetailsLine[];
  /** Exact complete option identities; selection writes its returned native launch, never an inferred field. */
  nativeDuration?: Readonly<{
    value: string | null;
    choices: readonly Readonly<{ id: string; title: string; unavailableReason?: string }>[];
    onChange: (id: string) => void;
    /** The contribution-declared native input, relocated here without a second selector. */
    editor?: React.ReactNode;
  }>;
  /** Producer-returned native expiry disclosure. Omission stays explicitly unavailable. */
  nativeExpiry?: string;
  /**
   * Offers an explicit time to stop or delete at (plan 52 Explicit deadline). A deadline does not wait
   * for work to finish, so it is authored only here, where its time, effect and interruption are
   * reviewed before anything is written. Account defaults never pass it; finite-only resources
   * always use their sole native Ends control (CD12).
   */
  deadline?: boolean;
  /**
   * A machine created for one Session offers keeping it until that Session is archived (owner ruling 2026-12-05, lab
   * machine-pick-1204 o-2 "Keep it: Until the Session is archived"): the archive effect is one more Keep it choice, written
   * beside the idle policy, which still applies until then. `flow` only; `effects` are the ones its provider can run.
   */
  archive?: Readonly<{
    effect: 'keep' | RetentionEffect;
    effects: readonly RetentionEffect[];
    /** What the machine is created for: a Session ends when archived, a Workflow's task when it finishes. */
    scope?: 'session' | 'task';
    onChange: (effect: 'keep' | RetentionEffect) => void;
  }>;
  /** Shows the "Keep it" label above the choices (the receipt); a section already titled Keep it hides it. */
  showLabel?: boolean;
  /** Local edits are synchronous; a live save returns false when it needs another review. */
  onChange: (policy: MachineRetentionPolicyV1) => void | Promise<boolean>;
  /** Retires the local proposed policy when the person cancels its review. */
  onCancel?: () => void;
  onReset: () => void | Promise<boolean>;
  disabled?: boolean;
  testID: string;
}>;

/**
 * The one Keep it / wake control (plans 51/52): Machine defaults, the configurator receipt, a preset
 * and a created machine all draw it. It never resolves policy; the caller passes the effective value
 * and the default it would reset to.
 */
export const ManagedMachineKeepControl = React.memo(
  function ManagedMachineKeepControl(props: ManagedMachineKeepControlProps) {
    if (props.finiteOnly) return <><KeepFinite {...props} />{keepTechnicalDetails(props)}</>;
    const { wakeShown, setRetention, setWake } = keepEditors(props);
    const control = props.presentation === 'flow' ? (
      <KeepFlowField {...props} wakeShown={wakeShown} setRetention={setRetention} setWake={setWake} />
    ) : props.presentation === 'field' ? (
      <KeepField
        {...props}
        wakeShown={wakeShown}
        setRetention={setRetention}
        setWake={setWake}
      />
    ) : (
      <KeepChoices
        {...props}
        wakeShown={wakeShown}
        setRetention={setRetention}
        setWake={setWake}
      />
    );
    return <>{control}{keepTechnicalDetails(props)}</>;
  },
);

/** The one place a Keep edit becomes a policy: wake follows the retention it is allowed with. */
function keepEditors(props: ManagedMachineKeepControlProps) {
  const wakeShown = props.canWake !== false && keepOffersWake(props.policy.retention);
  const setRetention = (retention: RetentionV1) => {
    const preserveWake = retention.kind === 'until-delete' ||
      (props.policy.retention.kind !== 'until-delete' && isMachineRetainedWakeEligibleV1(props.policy.retention));
    return props.onChange({
      retention,
      // Keep the authored wake choice for Until-delete or an existing Stop rule. A newly chosen
      // Stop retains D21's wake default; destruction and unsupported native wake stay off.
      wakeOnAcceptedMessage:
        props.canWake !== false && isMachineRetainedWakeEligibleV1(retention) &&
        (preserveWake ? props.policy.wakeOnAcceptedMessage : true),
    });
  };
  const setWake = (wake: boolean) =>
    props.onChange({
      retention: props.policy.retention,
      wakeOnAcceptedMessage: wake,
    });
  return { wakeShown, setRetention, setWake };
}

/**
 * The wake switch of a flow step's Keep (`presentation="flow"`): a line of the step like Start before Send, shown
 * only while the kept machine can be started again by a message.
 */
export function ManagedMachineKeepWake(props: ManagedMachineKeepControlProps) {
  const { wakeShown, setWake } = keepEditors(props);
  if (props.finiteOnly || props.capabilitiesAvailable === false || !wakeShown) return null;
  return <ManagedFlowSwitchLine testID={`${props.testID}:wake:switch`} label={retentionWakeLabel(props.leftToItsPerson)}
    description={props.costs?.starting ?? t('managedRetention.wakeHelp')} value={props.policy.wakeOnAcceptedMessage}
    disabled={props.disabled === true} onChange={setWake} />;
}

const ARCHIVE_CHOICE_PREFIX = 'archive:';
const ARCHIVE_TITLE = {
  session: { delete: 'managedRetention.untilSessionArchived', stop: 'managedRetention.stopWhenSessionArchived' },
  task: { delete: 'managedRetention.untilTaskFinishes', stop: 'managedRetention.stopWhenTaskFinishes' },
} as const;
const ARCHIVE_HINT = {
  session: { delete: 'managedRetention.untilSessionArchivedHint', stop: 'managedRetention.stopWhenSessionArchivedHint' },
  task: { delete: 'managedRetention.untilTaskFinishesHint', stop: 'managedRetention.stopWhenTaskFinishesHint' },
} as const;

/** A flow step's Keep: one field naming the rule, its consequence a small step below the box. */
function KeepFlowField(props: InnerProps) {
  const { theme } = useUnistyles();
  const fieldTheme = usePluginUiTheme(theme);
  const choices = React.useMemo(
    () => buildRetentionChoices({ current: props.policy.retention, effects: props.effects, parking: props.parking }),
    [props.effects, props.parking, props.policy.retention],
  );
  if (props.capabilitiesAvailable === false) return <UnavailableKeepPolicy {...props} />;
  const archive = props.archive;
  // Delete first: "Until the Session is archived" is the lab's line, beside "Until I delete it".
  const archiveEffects = archive ? (['delete', 'stop'] as const).filter((effect) => archive.effects.includes(effect)) : [];
  const archived = archive && archive.effect !== 'keep' && archiveEffects.includes(archive.effect) ? archive.effect : null;
  const idle = props.consequence(props.policy.retention);
  const scope = archive?.scope ?? 'session';
  const deleteOnEnd = t('managedRetention.consequence.deleteOnEnd');
  const archiveHint = archived ? t(ARCHIVE_HINT[scope][archived]) : undefined;
  return (
    <HappierField label={t('managedRetention.keepIt')} theme={fieldTheme} testID={`${props.testID}:consequence`}
      hint={[archiveHint, archived === 'delete' ? deleteOnEnd : undefined, idle].filter(Boolean).join(' ')}>
      <HappierChoiceField label={t('managedRetention.keepIt')} theme={fieldTheme} testID={`${props.testID}:retention`}
        value={archived ? `${ARCHIVE_CHOICE_PREFIX}${archived}` : retentionChoiceId(props.policy.retention)} disabled={props.disabled}
        options={[
          ...archiveEffects.map((effect) => ({
            value: `${ARCHIVE_CHOICE_PREFIX}${effect}`, label: t(ARCHIVE_TITLE[scope][effect]),
            ...(effect === 'delete' ? { description: deleteOnEnd } : {}),
          })),
          ...choices.map((choice) => ({
            value: choice.id, label: choice.title,
            ...(choice.retention.kind !== 'until-delete' && choice.retention.effect === 'delete'
              ? { description: props.consequence(choice.retention) } : {}),
          })),
        ]}
        onChange={(id) => {
          const effect = archiveEffects.find((candidate) => id === `${ARCHIVE_CHOICE_PREFIX}${candidate}`);
          if (effect && archive) {
            archive.onChange(effect);
            // Kept until the archive, so an idle rule that would delete it sooner parks it instead.
            const retention = props.policy.retention;
            if (retention.kind !== 'until-delete' && retention.effect === 'delete')
              props.setRetention(props.effects?.includes('stop') === false ? { kind: 'until-delete' } : { ...retention, effect: 'stop' });
            return;
          }
          const choice = choices.find((candidate) => candidate.id === id);
          if (!choice) return;
          archive?.onChange('keep');
          props.setRetention(choice.retention);
        }} />
    </HappierField>
  );
}

function keepTechnicalDetails(props: ManagedMachineKeepControlProps) {
  if (!props.unavailableDetails?.length) return null;
  // It belongs to the Keep row above it: the small inline toggle, not a counted section row of its own.
  return (
    <ItemGroupRowPositionBoundary>
      <TechnicalDetailsDisclosure
        title={t('approvals.technicalDetails')}
        lines={props.unavailableDetails}
        testID={`${props.testID}.technical-details`}
      />
    </ItemGroupRowPositionBoundary>
  );
}

function UnavailableKeepPolicy(props: ManagedMachineKeepControlProps) {
  // One row says the current rule and why it cannot change yet; no second row, no trailing rule.
  return <Item testID={`${props.testID}:retention`} title={t('managedRetention.whenUnused')}
    subtitle={[
      describeRetention(props.policy.retention, undefined, props.parking),
      props.nativeExpiry,
      props.unavailableReason ?? (!props.nativeExpiry ? t('managedMachines.options.unavailable') : undefined),
    ].filter(Boolean).join('\n')}
    subtitleLines={0} mode="info" showChevron={false} />;
}

function KeepFinite(props: ManagedMachineKeepControlProps) {
  const [open, setOpen] = React.useState(false);
  const duration = props.nativeDuration;
  if (props.capabilitiesAvailable === false) return <UnavailableKeepPolicy {...props} />;
  return <>
    {duration?.editor ? <SectionContentRow testID={`${props.testID}:retention`}>
      <Text style={styles.quiet}>{t('managedRetention.ends')}</Text>
      {duration.editor}
    </SectionContentRow> : duration?.choices.length ? <DropdownMenu open={open} onOpenChange={setOpen} variant="selectable" search={false}
      selectedId={duration.value} showCategoryTitles={false} matchTriggerWidth connectToTrigger rowKind="item"
      itemTrigger={{ title: t('managedRetention.ends'), showSelectedSubtitle: false,
        itemProps: { testID: `${props.testID}:retention`, disabled: props.disabled } }}
      items={duration.choices.map(choice => ({ id: choice.id, title: choice.title, disabled: choice.unavailableReason !== undefined }))}
      onSelect={id => {
        setOpen(false);
        if (!props.disabled && duration.choices.some(choice => choice.id === id && !choice.unavailableReason)) duration.onChange(id);
      }} /> : <Item testID={`${props.testID}:retention`} title={t('managedRetention.ends')}
        subtitle={props.nativeExpiry ?? t('managedMachines.options.unavailable')} mode="info" showChevron={false} />}
    <SectionContentRow testID={`${props.testID}:consequence`}>
      <Text style={styles.consequence}>{describeFiniteRetention(props.policy.retention)}</Text>
      {duration?.choices.length ? <Text style={styles.quiet}>{props.nativeExpiry ?? t('managedMachines.options.unavailable')}</Text> : null}
      {!props.inherited ? <ResetLink testID={`${props.testID}:reset`} onPress={props.onReset}
        disabled={props.disabled || !props.defaultPolicy} /> : null}
    </SectionContentRow>
  </>;
}

type InnerProps = ManagedMachineKeepControlProps &
  Readonly<{
    wakeShown: boolean;
    setRetention: (retention: RetentionV1) => void | Promise<boolean>;
    setWake: (wake: boolean) => void;
  }>;

function KeepField(props: InnerProps) {
  const [open, setOpen] = React.useState(false);
  const choices = React.useMemo(
    () =>
      buildRetentionChoices({
        current: props.policy.retention,
        effects: props.effects,
        parking: props.parking,
      }),
    [props.effects, props.parking, props.policy.retention],
  );
  if (props.capabilitiesAvailable === false) return <UnavailableKeepPolicy {...props} />;
  return (
    <>
      <DropdownMenu
        open={open}
        onOpenChange={setOpen}
        variant="selectable"
        search={false}
        selectedId={retentionChoiceId(props.policy.retention)}
        showCategoryTitles={false}
        matchTriggerWidth
        connectToTrigger
        rowKind="item"
        itemTrigger={{
          title: t('managedRetention.whenUnused'),
          showSelectedSubtitle: false,
          itemProps: {
            testID: `${props.testID}:retention`,
            accessoryLayout: 'adaptive',
            disabled: props.disabled,
          },
        }}
        items={choices.map((choice) => ({
          id: choice.id,
          title: choice.title,
          ...(choice.retention.kind !== 'until-delete' && choice.retention.effect === 'delete'
            ? { subtitle: props.consequence(choice.retention) } : {}),
        }))}
        onSelect={(id) => {
          setOpen(false);
          const choice = choices.find((candidate) => candidate.id === id);
          if (choice) props.setRetention(choice.retention);
        }}
      />
      {props.wakeShown ? (
        <Item
          testID={`${props.testID}:wake`}
          title={retentionWakeLabel(props.leftToItsPerson)}
          subtitle={props.costs?.starting}
          showChevron={false}
          disabled={props.disabled}
          rightElement={
            <Switch
              testID={`${props.testID}:wake:switch`}
              accessibilityLabel={retentionWakeLabel(props.leftToItsPerson)}
              value={props.policy.wakeOnAcceptedMessage}
              disabled={props.disabled}
              onValueChange={props.setWake}
            />
          }
          onPress={
            props.disabled
              ? undefined
              : () => props.setWake(!props.policy.wakeOnAcceptedMessage)
          }
        />
      ) : null}
      <SectionContentRow testID={`${props.testID}:consequence`}>
        <Text style={styles.consequence}>
          {props.consequence(props.policy.retention)}
        </Text>
        {props.inherited ? null : (
          <View style={styles.footer}>
            <ResetLink
              testID={`${props.testID}:reset`}
              onPress={props.onReset}
              disabled={props.disabled || !props.defaultPolicy}
            />
            {props.defaultPolicy ? <Text style={styles.quiet} numberOfLines={1}>
              {t('managedRetention.defaultIs', {
                value: describeDefaultPolicy(props.defaultPolicy),
              })}
            </Text> : null}
          </View>
        )}
      </SectionContentRow>
    </>
  );
}

function KeepChoices(props: InnerProps) {
  const { theme } = useUnistyles();
  const radioTheme = usePluginUiTheme(theme);
  const choices = React.useMemo(
    () =>
      buildRetentionKindChoices({
        current: props.policy.retention,
        effects: props.effects,
        parking: props.parking,
      }),
    [props.effects, props.parking, props.policy.retention],
  );
  const effects = props.effects ?? DEADLINE_EFFECTS;
  const current = props.policy.retention;
  const [draft, setDraft] = React.useState<DeadlineDraft | null>(null);
  // With authoring on, one row stands for the deadline: the current one by its time, else the offer.
  const rows = React.useMemo(
    (): readonly KeepChoiceRow[] =>
      props.deadline && effects.length > 0
        ? [
            ...choices.filter((choice) => choice.retention.kind !== 'deadline'),
            {
              id: DEADLINE_CHOICE_ID,
              title:
                current.kind === 'deadline'
                  ? describeRetention(current, undefined, props.parking)
                  : t('managedRetention.atTime'),
            },
          ]
        : choices,
    [choices, current, effects.length, props.deadline, props.parking],
  );
  const selectedId =
    draft || (props.deadline && current.kind === 'deadline')
      ? DEADLINE_CHOICE_ID
      : retentionChoiceId(current);
  const choose = (row: KeepChoiceRow) => {
    if (row.retention) {
      setDraft(null);
      props.setRetention(row.retention);
      return;
    }
    // Choosing the deadline opens its editor; nothing is written until it is reviewed and set.
    const nowMs = Date.now();
    setDraft({
      nowMs,
      effect:
        current.kind === 'deadline' && effects.includes(current.effect)
          ? current.effect
          : effects[0]!,
      time: toHappierLocalDateTimeDraft(
        new Date(
          current.kind === 'deadline' && current.at > nowMs
            ? current.at
            : nowMs + DEADLINE_EDIT_START_MS,
        ),
      ),
    });
  };
  // Until its capability owner qualifies it, the rule keeps the same rows, read-only, with the reason where the
  // consequence goes: their arrival only enables them, so nothing below moves. The draft's owner stays mounted.
  const readOnly = props.capabilitiesAvailable === false;
  const disabled = props.disabled || readOnly;
  const defaultId = props.defaultPolicy ? retentionChoiceId(props.defaultPolicy.retention) : null;
  const shownDraft = readOnly ? null : draft;
  return (
    <View testID={props.testID} style={styles.choices}>
      <View style={[styles.head, props.showLabel ? null : styles.headEnd]}>
        {props.showLabel ? (
          <Text style={styles.quiet}>{t('managedRetention.keepIt')}</Text>
        ) : null}
        {props.inherited ? null : (
          <ResetLink
            testID={`${props.testID}:reset`}
            onPress={async () => {
              const saved = await props.onReset();
              if (saved !== false) setDraft(currentDraft => currentDraft === draft ? null : currentDraft);
            }}
            disabled={disabled || !props.defaultPolicy}
            underline
          />
        )}
      </View>
      <HappierRadioChoiceList<string>
        accessibilityLabel={t('managedRetention.keepIt')}
        options={rows}
        value={selectedId}
        disabled={disabled}
        theme={radioTheme}
        testIDPrefix={`${props.testID}:choice`}
        onChange={(id) => {
          const row = rows.find((candidate) => candidate.id === id);
          if (row) choose(row);
        }}
        renderTitle={(option) => {
          // The default choice says so beside its name; Always on carries its cost in the right column (lab af-config K).
          const isDefault = option.id === defaultId;
          const cost = option.id === 'until-delete' ? props.costs?.alwaysOn : undefined;
          return isDefault || cost ? (
            <View style={styles.choiceRow}>
              <Text style={[styles.choiceText, styles.choiceTitle]}>{option.title}</Text>
              {isDefault ? <Text testID={`${props.testID}:choice:${option.id}:default`} style={styles.quiet}>{t('common.default')}</Text> : null}
              {cost ? <Text testID={`${props.testID}:choice:until-delete:cost`} style={styles.choiceCost} numberOfLines={1}>{cost}</Text> : null}
            </View>
          ) : <Text style={styles.choiceText}>{option.title}</Text>;
        }}
      />
      {shownDraft ? (
        <DeadlineEditor
          draft={shownDraft}
          effects={effects}
          parking={props.parking}
          disabled={props.disabled}
          testID={`${props.testID}:deadline`}
          consequence={props.consequence}
          onChange={setDraft}
          onCancel={() => { setDraft(null); props.onCancel?.(); }}
          onConfirm={async (retention) => {
            const saved = await props.setRetention(retention);
            if (saved !== false) setDraft(currentDraft => currentDraft === draft ? null : currentDraft);
          }}
        />
      ) : readOnly ? (
        // Read-only, the reason it cannot change yet takes the consequence's reserved lines.
        <Text testID={`${props.testID}:consequence`} style={[styles.consequence, styles.reserved]} accessibilityLiveRegion="polite">
          {props.unavailableReason ?? props.nativeExpiry ?? t('managedMachines.options.unavailable')}
        </Text>
      ) : props.deadline && current.kind === 'deadline' && !isDeleteNobodyCarriesOut(current, props.leftToItsPerson) ? (
        <View style={[styles.reserved, styles.deadlineNote]} accessibilityLiveRegion="polite">
          {current.effect === 'delete' ? <Text style={styles.consequence}>{props.consequence(current)}</Text> : null}
          <InterruptsNote testID={`${props.testID}:consequence`} />
        </View>
      ) : (
        // The consequence keeps its height so the actions below never move as the choice changes.
        <Text
          testID={`${props.testID}:consequence`}
          style={[styles.consequence, styles.reserved]}
          accessibilityLiveRegion="polite"
        >
          {props.consequence(props.policy.retention)}
        </Text>
      )}
      {props.wakeShown && !shownDraft ? (
        <View style={styles.wake}>
          <View style={styles.wakeText}>
            <Text style={styles.choiceText}>{retentionWakeLabel(props.leftToItsPerson)}</Text>
            {/* One rule: what a start bills when the price is known, else only that opening never starts it. */}
            <Text testID={`${props.testID}:wake:help`} style={styles.quiet}>{props.costs?.starting ?? t('managedRetention.wakeHelp')}</Text>
          </View>
          <Switch
            testID={`${props.testID}:wake:switch`}
            accessibilityLabel={retentionWakeLabel(props.leftToItsPerson)}
            value={props.policy.wakeOnAcceptedMessage}
            disabled={disabled}
            onValueChange={props.setWake}
          />
        </View>
      ) : null}
    </View>
  );
}

const DEADLINE_CHOICE_ID = 'deadline';
const DEADLINE_EFFECTS: readonly RetentionEffect[] = ['stop', 'delete'];
/** An hour ahead is a place to start editing from; it is never a default answer. */
const DEADLINE_EDIT_START_MS = 60 * 60 * 1000;

type KeepChoiceRow = Readonly<{
  id: string;
  title: string;
  /** Absent on the deadline row: its value comes from the reviewed editor. */
  retention?: RetentionV1;
}>;

type DeadlineDraft = Readonly<{
  /** The preview's future bound, advanced if Set finds the deadline has passed. */
  nowMs: number;
  effect: RetentionEffect;
  time: HappierLocalDateTimeDraft;
}>;

/**
 * The explicit deadline's time and effect, then its consequence: what happens, when, and that it does
 * not wait for work. Set is the only write; Cancel and a past time leave the policy as it was.
 */
function DeadlineEditor(
  props: Readonly<{
    draft: DeadlineDraft;
    effects: readonly RetentionEffect[];
    parking?: RetentionParking;
    disabled?: boolean;
    testID: string;
    consequence: (retention: RetentionV1) => string;
    onChange: (draft: DeadlineDraft) => void;
    onCancel: () => void;
    onConfirm: (retention: RetentionV1) => void;
  }>,
) {
  const { draft } = props;
  const at = resolveHappierFutureLocalDateTime(draft.time, draft.nowMs);
  const retention: RetentionV1 | null =
    at === null
      ? null
      : { kind: 'deadline', at, effect: draft.effect };
  return (
    <View testID={props.testID} style={styles.deadline}>
      {props.effects.length > 1 ? (
        <SegmentedTabBar<RetentionEffect>
          role="radiogroup"
          accessibilityLabel={t('managedRetention.deadlineEffect')}
          testIDPrefix={`${props.testID}:effect`}
          tabs={props.effects.map((effect) => ({
            id: effect,
            label:
              effect === 'delete'
                ? t('managedRetention.scopeDelete')
                : props.parking === 'suspend'
                  ? t('managedMachines.actions.suspend')
                  : t('managedRetention.scopeStop'),
          }))}
          activeTabId={draft.effect}
          onSelectTab={(effect) => props.onChange({ ...draft, effect })}
          labelSize="field"
          disabled={props.disabled}
        />
      ) : null}
      <LocalDateTimeEditor
        nowMs={draft.nowMs}
        value={draft.time}
        onChange={(time) => props.onChange({ ...draft, time })}
        testIDPrefix={props.testID}
        labels={{
          date: t('managedRetention.deadlineDate'),
          time: t('managedRetention.deadlineTime'),
          pastInstant: t('managedRetention.deadlinePast'),
        }}
      />
      {/* The review keeps its height, so Set never moves while a time is being typed. */}
      <View style={styles.review} accessibilityLiveRegion="polite">
        {retention ? (
          <>
            <Text testID={`${props.testID}:review`} style={styles.reviewTitle}>
              {retention.effect === 'delete' ? props.consequence(retention) : describeRetention(retention, undefined, props.parking)}
            </Text>
            <InterruptsNote testID={`${props.testID}:interrupts`} />
          </>
        ) : null}
      </View>
      <View style={styles.deadlineActions}>
        <RoundButton
          testID={`${props.testID}:cancel`}
          size="small"
          display="inverted"
          title={t('common.cancel')}
          onPress={props.onCancel}
        />
        <RoundButton
          testID={`${props.testID}:confirm`}
          size="small"
          title={t('managedRetention.setDeadline')}
          disabled={props.disabled || retention === null}
          onPress={() => {
            if (!retention) return;
            const nowMs = Date.now();
            const confirmedAt = resolveHappierFutureLocalDateTime(draft.time, nowMs);
            if (confirmedAt === null) {
              props.onChange({ ...draft, nowMs });
              return;
            }
            props.onConfirm({ ...retention, at: confirmedAt });
          }}
        />
      </View>
    </View>
  );
}

/** A deadline's one standing consequence: it does not wait for work to finish. */
function InterruptsNote(props: Readonly<{ testID: string }>) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.interrupts}>
      <Icon name="warning" size={14} color={theme.colors.state.warning.foreground} />
      <Text testID={props.testID} style={styles.interruptsText}>
        {t('managedRetention.interrupts')}
      </Text>
    </View>
  );
}

function ResetLink(
  props: Readonly<{
    testID: string;
    onPress: () => void;
    disabled?: boolean;
    underline?: boolean;
  }>,
) {
  return (
    <HappierPressable
      testID={props.testID}
      accessibilityRole="button"
      disabled={props.disabled}
      onPress={props.onPress}
    >
      <Text style={[styles.reset, props.underline ? styles.underline : null, props.disabled ? styles.resetDisabled : null]}>
        {t('managedRetention.resetToDefault')}
      </Text>
    </HappierPressable>
  );
}

const rowDescription = happierPageTextMetrics('rowDescription');

const styles = StyleSheet.create((theme) => ({
  consequence: {
    ...Typography.default(),
    ...rowDescription,
    color: theme.colors.text.secondary,
  },
  reserved: {
    // Two description lines: the longest consequence at the receipt's width.
    minHeight: rowDescription.lineHeight * 2,
    marginTop: theme.space.s6,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
    marginTop: theme.space.s8,
  },
  quiet: {
    ...Typography.default(),
    ...happierPageTextMetrics('meta'),
    color: theme.colors.text.tertiary,
    flexShrink: 1,
  },
  reset: {
    ...Typography.default('semiBold'),
    ...happierPageTextMetrics('meta'),
    color: theme.colors.text.primary,
  },
  resetDisabled: { color: theme.colors.text.disabled },
  underline: {
    textDecorationLine: 'underline',
    textDecorationColor: theme.colors.border.default,
  },
  choices: {
    width: '100%',
  },
  head: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: theme.space.s8,
    marginBottom: theme.space.s4,
  },
  headEnd: {
    justifyContent: 'flex-end',
  },
  choiceText: {
    ...Typography.default(),
    ...rowDescription,
    color: theme.colors.text.primary,
  },
  choiceRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: theme.space.s8,
  },
  choiceTitle: {
    flexShrink: 1,
  },
  choiceCost: {
    ...Typography.default(),
    ...Typography.tabular(),
    ...happierPageTextMetrics('meta'),
    color: theme.colors.text.tertiary,
    marginLeft: 'auto',
  },
  deadline: {
    gap: theme.space.s12,
    marginTop: theme.space.s8,
    paddingTop: theme.space.s12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.subtle,
  },
  review: {
    // One title line and two warning lines at the receipt's width.
    minHeight: rowDescription.lineHeight * 3 + 4,
    gap: theme.space.s4,
  },
  reviewTitle: {
    ...Typography.default('semiBold'),
    ...rowDescription,
    color: theme.colors.text.primary,
  },
  deadlineNote: {
    marginTop: theme.space.s6,
  },
  interrupts: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s6,
  },
  interruptsText: {
    ...Typography.default(),
    ...rowDescription,
    color: theme.colors.text.secondary,
    flex: 1,
    minWidth: 0,
  },
  deadlineActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: theme.space.s10,
  },
  wake: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
    marginTop: theme.space.s8,
    paddingTop: theme.space.s10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.subtle,
  },
  wakeText: {
    flex: 1,
    minWidth: 0,
  },
}));
