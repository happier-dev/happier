import type { ComponentType, ReactNode } from 'react';
import { View } from 'react-native';
import { resolveHappierUiPalette, useOptionalHappierUiPalette, useOptionalHappierUiTheme } from '../../environment/context.js';
import { HappierText } from '../text/Text.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { happierFocusRingStyle } from '../interaction/focusVisible.js';
import { HappierSegmentedChoice } from '../form/SegmentedChoice.js';

export type HappierShareTextProps = Readonly<{
  children: ReactNode;
  tone?: 'primary' | 'secondary' | 'selected' | 'strong' | 'destructive';
  /** `meta`: a fact line's smaller step (the share summary); the row step otherwise. */
  variant?: 'meta';
  testID?: string;
  accessibilityLiveRegion?: 'polite';
}>;

/** A grant's few access levels as one single-choice control; the caller's choice order is kept. */
export type HappierShareChoiceProps = Readonly<{
  accessibilityLabel: string;
  choices: readonly (HappierShareAction & Readonly<{ id: string }>)[];
  disabled?: boolean;
}>;

/** An action that ends a row's sentence ("Disabled · Open"). */
export type HappierShareLinkProps = Readonly<{ label: string; onPress: () => unknown; testID?: string; accessibilityLabel?: string }>;

export type HappierShareHost = Readonly<{
  Text: ComponentType<HappierShareTextProps>;
  /** The host's segmented value control; plugin surfaces draw the shared segmented choice. */
  Choice?: ComponentType<HappierShareChoiceProps>;
  /** The host's text link for an action that ends a sentence; a quiet row action without it. */
  Link?: ComponentType<HappierShareLinkProps>;
  focusColor: string;
  borderColor: string;
  noteColor: string;
  /** The host's hit-area request for row actions; it sizes their hit area, never their drawing. */
  minimumTargetSize?: number;
}>;

/** Core injects its typography/theme; plugin surfaces use their mounted environment. */
export function useHappierShareHost(host: HappierShareHost | undefined): HappierShareHost {
  const theme = useOptionalHappierUiTheme();
  if (host) return host;
  if (!theme) throw new Error('Sharing presentation requires a mounted theme or a host binding.');
  return { Text: DefaultText, focusColor: theme.colors.focus, borderColor: theme.colors.divider, noteColor: theme.colors.surface };
}

function DefaultText({ tone = 'primary', variant, ...props }: HappierShareTextProps) {
  return <HappierText {...props} variant={variant ?? 'label'} tone={tone === 'secondary' ? 'secondary' : tone === 'selected' ? 'accent'
    : tone === 'destructive' ? 'danger' : 'neutral'} style={tone === 'strong' ? { fontWeight: '600' } : undefined} />;
}

function DefaultChoice(props: HappierShareChoiceProps) {
  const theme = useOptionalHappierUiTheme();
  if (!theme) throw new Error('Sharing level choices require a mounted theme or a Choice binding.');
  const palette = useOptionalHappierUiPalette(theme) ?? resolveHappierUiPalette(theme);
  return <HappierSegmentedChoice accessibilityLabel={props.accessibilityLabel} disabled={props.disabled}
    segments={props.choices.map(choice => ({ key: choice.id, label: choice.label, selected: choice.selected === true,
      disabled: choice.disabled === true, testID: choice.testID, accessibilityLabel: choice.accessibilityLabel }))}
    onSelect={index => { const choice = props.choices[index]; if (choice && !choice.selected && !choice.disabled) void choice.onPress(); }}
    colors={{ track: palette.segmentTrack, thumb: palette.segmentThumb, thumbLift: palette.segmentThumbLift,
      label: theme.colors.secondaryText, activeLabel: theme.colors.text, focusRing: theme.colors.focus }} />;
}

export type HappierShareAction = Readonly<{
  label: string;
  onPress: () => unknown;
  testID?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  selected?: boolean;
  /** An action that takes access away reads as one. */
  tone?: 'destructive';
  trailing?: ReactNode;
}>;

export type HappierShareRowActionProps = HappierShareAction & Readonly<{
  host?: HappierShareHost;
  /** Set where the action is a row's trailing value: its text ends on the row's edge, like static meta beside it. */
  endsRow?: boolean;
  /** Set where the action leads a line of the row's column: its text starts on the column's edge, under the title. */
  startsRow?: boolean;
}>;

/** One quiet operation/choice, using the shared keyboard and focus-visible owner. */
export function HappierShareRowAction(props: HappierShareRowActionProps) {
  const host = useHappierShareHost(props.host);
  const { Text } = host;
  return <HappierPressable testID={props.testID} accessibilityRole="button"
    accessibilityLabel={props.accessibilityLabel ?? props.label} selected={props.selected}
    hitTarget={host.minimumTargetSize}
    disabled={props.disabled} onPress={props.onPress} style={state => ({
      justifyContent: 'center', paddingHorizontal: 8,
      paddingLeft: props.startsRow ? 0 : 8,
      paddingRight: props.trailing || props.endsRow ? 0 : 8,
      ...happierFocusRingStyle({ visible: state.focused, color: host.focusColor, shapeless: true }),
    })}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      <Text tone={props.tone ?? (props.selected ? 'selected' : 'primary')}>{props.label}</Text>{props.trailing}
    </View>
  </HappierPressable>;
}

export type HappierShareLevelControlProps = HappierShareRowActionProps & Readonly<{ lock?: ReactNode }>;

/** Already-qualified level and optional lock/chevron; the caller decides what pressing means. */
export function HappierShareLevelControl({ lock, ...props }: HappierShareLevelControlProps) {
  return <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
    {lock}<HappierShareRowAction {...props} endsRow />
  </View>;
}

export type HappierShareGrantRemoval =
  | Readonly<{ kind: 'allowed'; request: HappierShareAction }>
  | Readonly<{ kind: 'confirming'; consequences: readonly string[]; consequenceTestID?: string; confirm: HappierShareAction; cancel: HappierShareAction }>
  | Readonly<{ kind: 'blocked'; explain: HappierShareAction }>;

/** One level and what it allows, in the caller's words ("Can edit" — "also decide its findings"). */
export type HappierShareLevelMeaning = Readonly<{ label: string; text: string }>;

/**
 * What each level allows, one level per line, so a level and its meaning never run into the next one's
 * label. The sheet's legend and an open grant's level choice draw the same lines.
 */
export function HappierShareLevelMeanings(props: Readonly<{ levels: readonly HappierShareLevelMeaning[]; host: HappierShareHost; variant?: 'meta' }>) {
  const { Text } = props.host;
  return <View style={{ flexDirection: 'column' }}>{props.levels.map(line => <View key={line.label} style={{ maxWidth: '100%', flexShrink: 1 }}>
    {/* The dash keeps the level and what it allows as two readable parts ("Can view — read the session"). */}
    <Text tone="secondary" variant={props.variant}><Text tone="strong" variant={props.variant}>{line.label}</Text>{` — ${line.text}`}</Text>
  </View>)}</View>;
}

export type HappierShareGrantRowProps = Readonly<{
  /**
   * Caller order and supported choices are preserved; this presenter has no level policy. A level's `help`
   * says what it allows, drawn under the choice so the meaning is read before a level is pressed.
   */
  levels?: readonly (HappierShareAction & Readonly<{ id: string; help?: string }>)[];
  /** The level group's accessible name ("Maya, access level"). */
  levelsAccessibilityLabel?: string;
  busy?: boolean;
  lockedReason?: string;
  /** The one way out of a locked level, ending its reason's line. */
  lockedAction?: HappierShareAction;
  details?: ReactNode;
  error?: string;
  retry?: HappierShareAction;
  removal?: HappierShareGrantRemoval;
  host?: HappierShareHost;
}>;

/** One expanded grant's controls. Reads, writes, policy and confirmation state stay caller-owned. */
export function HappierShareGrantRow(props: HappierShareGrantRowProps) {
  const host = useHappierShareHost(props.host);
  const { Text } = host;
  const Choice = host.Choice ?? DefaultChoice;
  const Link = host.Link;
  const removal = props.removal;
  const action = (value: HappierShareAction, busy = false, startsRow = false, endsRow = false) => <HappierShareRowAction {...value}
    disabled={busy || value.disabled} host={host} startsRow={startsRow} endsRow={endsRow} />;
  // One choice is not a choice: the row's level control already states it.
  const levels = props.levels && props.levels.length > 1 ? props.levels : undefined;
  // Choosing a level applies it at once, so what each offered level allows is said beside the choice, not behind Details.
  const meanings = levels?.flatMap(level => level.help ? [{ label: level.label, text: level.help }] : []) ?? [];
  const request = removal?.kind === 'allowed' ? removal.request : undefined;
  // One column on the row's text edge: a level to choose (with the way out at its end, or on that edge when it wraps), then what this grant
  // still needs (the caller's details) with why its level is held under it, and removal last.
  return <View style={{ gap: 8 }}>
    {levels ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 16, rowGap: 8 }}>
      <Choice accessibilityLabel={props.levelsAccessibilityLabel ?? ''} disabled={props.busy}
        choices={levels.map(level => ({ ...level, disabled: props.busy || level.disabled }))} />
      {request ? action({ tone: 'destructive', ...request }, props.busy, true, true) : null}
    </View> : null}
    {meanings.length ? <HappierShareLevelMeanings host={host} levels={meanings} variant="meta" /> : null}
    {props.details}
    {props.lockedReason && props.lockedAction ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' }}>
      <Text tone="secondary">{`${props.lockedReason} · `}</Text>
      {Link ? <Link {...props.lockedAction} /> : action(props.lockedAction, false, true)}
    </View> : props.lockedReason ? <Text tone="secondary">{props.lockedReason}</Text> : null}
    {props.error ? <Text accessibilityLiveRegion="polite" tone="secondary">{props.error}</Text> : null}
    {props.retry ? action(props.retry, false, true) : null}
    {request && !levels ? action({ tone: 'destructive', ...request }, props.busy, true) : null}
    {removal?.kind === 'confirming' ? <>
      {removal.consequences.map(consequence => <Text key={consequence} testID={removal.consequenceTestID}
        accessibilityLiveRegion="polite" tone="secondary">{consequence}</Text>)}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {action({ tone: 'destructive', ...removal.confirm }, props.busy, true)}{action(removal.cancel, props.busy)}
      </View>
    </> : null}
    {removal?.kind === 'blocked' ? action(removal.explain, false, true) : null}
  </View>;
}
