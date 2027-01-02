import * as React from 'react';
import { flattenHappierModalCardFooterActions, HappierModalCardFooterActions, resolveHappierModalCardFooterNoteLines, type HappierModalCardFooterNote } from '@happier-dev/plugin-ui/presentation';
import { Platform, View, type LayoutChangeEvent } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { useDeviceType } from '@/utils/platform/responsive';
import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useIsBottomSheet } from './sheetDragDismiss';

/** A flow's way back one step, declared once on the card chrome (`back`). */
export type ModalCardFlowBack = Readonly<{ onPress: () => void; title?: string; testID?: string; disabled?: boolean }>;

/**
 * The card frame hands a flow's Back to its footer here when the footer draws it: beside the primary, as the quiet
 * ghost action (on a phone pair, on its own line under the primary). A phone flow sheet with a question head draws it
 * as the head's chevron instead and hands the footer nothing; the frame is the one decider, the footer draws what it is given.
 */
export const ModalCardFlowBackContext = React.createContext<ModalCardFlowBack | null>(null);

/** Core's sheet, localized dismissal and text bindings for the shared short-card footer. */
export function ModalCardFooterActions(props: Readonly<{
  /** The quiet dismissal; `title` names it when it is not Cancel (Back one step in, Close after a run). */
  cancel?: Readonly<{ onPress: () => void; testID?: string; disabled?: boolean; title?: string; display?: 'secondary'; leading?: React.ReactNode }>;
  /** Keeps `cancel` in a phone sheet's footer beside its one main action; without it the head's X is the way out there. */
  phoneCancel?: boolean;
  /** One line, or two short lines that stack on a wide footer (a cost over "Cancel any time") and join on a phone. */
  note?: HappierModalCardFooterNote | null;
  noteTestID?: string;
  /**
   * A quiet way out (Deploy an app's "Or ask an agent to set it up"). Alone it takes the note's place; beside a one-line
   * note it continues it after " · " ("Kept from before you closed · Start over").
   */
  noteAction?: Readonly<{ label: string; onPress: () => void; testID?: string }> | null;
  /** A control in the note's place (a Review start's Machine chip); it wins over `noteAction` and `note`. */
  lead?: React.ReactNode;
  /**
   * The lead is a compact control (a Machine chip) that keeps its place at the start of the actions' row and shortens
   * its own label there: on a wide footer, and on a phone sheet beside one primary. A lead of words is never cut; it
   * takes its own line instead.
   */
  leadBeside?: boolean;
  /**
   * What the person must read before the primary (why it cannot be pressed, or what it asks), where its own line may be
   * out of view. A phone sheet keeps it on its own line above the actions, where a note has no room; elsewhere it takes
   * the note's place.
   */
  status?: string | null;
  statusTestID?: string;
  /** `danger`: what the person pressed didn't get through. It carries the failure mark, so it never reads as the note. */
  statusTone?: 'danger';
  children?: React.ReactNode;
}>): React.ReactElement {
  const { theme } = useUnistyles();
  const phoneSheet = useIsBottomSheet();
  const phone = useDeviceType() === 'phone';
  const flowBack = React.useContext(ModalCardFlowBackContext);
  const back = flowBack
    ? <RoundButton display="ghost" onPress={flowBack.onPress} title={flowBack.title ?? t('common.back')}
        {...(flowBack.testID === undefined ? {} : { testID: flowBack.testID })}
        {...(flowBack.disabled === undefined ? {} : { disabled: flowBack.disabled })} />
    : null;
  const cancel = props.cancel
    ? <FooterActionHeight><RoundButton {...props.cancel} display={props.cancel.display ?? 'ghost'} title={props.cancel.title ?? t('common.cancel')} /></FooterActionHeight>
    : null;
  // One element per action, so a phone sheet still counts and orders them (primary on top of a pair).
  const actions = flattenHappierModalCardFooterActions([back, props.children])
    .map(({ key, action }) => <FooterActionHeight key={key}>{action}</FooterActionHeight>);
  const noteLink = props.noteAction ? <TextLinkButton testID={props.noteAction.testID} size="meta" label={props.noteAction.label}
    onPress={props.noteAction.onPress} /> : null;
  // Whole: a refusal says what to do next in its last words.
  const statusColor = props.statusTone === 'danger' ? theme.colors.state.danger.textForeground : theme.colors.text.secondary;
  const statusText = props.status ? <Text testID={props.statusTestID} variant="meta"
    style={{ color: statusColor, flexShrink: 1 }}>{props.status}</Text> : null;
  const status = statusText && props.statusTone === 'danger'
    ? <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s6, flexShrink: 1 }}>
        <Icon name="warning-circle" size={16} color={statusColor} />
        {statusText}
      </View>
    : statusText;
  // A phone's footer is too narrow for the way out beside two actions (QA 320): it takes its own line above them, as a
  // status does on a phone sheet, which keeps only its actions on their row.
  const noteLines = resolveHappierModalCardFooterNoteLines(props.note, phone);
  const noteAction = noteLink && noteLines.length === 1
    ? <View testID={props.noteTestID} style={{ flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', flexShrink: 1 }}>
        <Text variant="meta" style={{ color: theme.colors.text.secondary }}>{`${noteLines[0]} · `}</Text>
        {noteLink}
      </View>
    : noteLink;
  // A phone sheet's note stands centred on its own line above the full-width actions (deploy-flow-final f-*-390).
  const noteAlign = phoneSheet ? 'center' as const : undefined;
  const note = noteLines.length === 0 ? null : noteLines.length === 1
    ? <Text testID={props.noteTestID} variant="meta" numberOfLines={2} style={{ color: theme.colors.text.secondary, textAlign: noteAlign }}>{noteLines[0]}</Text>
    : <View testID={props.noteTestID}>{noteLines.map((line) => <Text key={line} variant="meta" numberOfLines={1}
        style={{ color: theme.colors.text.secondary }}>{line}</Text>)}</View>;
  // A phone sheet keeps its note (a two-line one joined), or the control in its place (a Connect trust line, a Review
  // start's Machine chip), centred on its own line above the actions; only Cancel leaves for the head's X.
  // A wide footer's lead is never cut to fit (a Connect primary carries an account name of any length): measured at its
  // natural width against the room beside the actions, it takes its own full-width line above them when it does not fit.
  // A compact control beside a phone sheet's one primary stands where a wide footer puts it (lab `start-sheet` 390).
  const leadOnRow = Boolean(props.lead) && phoneSheet && props.leadBeside === true && actions.length === 1 && !status;
  // A failure is fitted the same way: beside long buttons its sentence would be squeezed into a narrow column.
  const wideLead = phoneSheet || (props.lead && props.leadBeside) ? null : props.lead || (props.statusTone === 'danger' ? status : null);
  const leadFit = useWideLeadFit(wideLead === null ? null : props.lead ? 'lead' : props.status ?? null);
  if (leadOnRow) return <HappierModalCardFooterActions phoneSheet={false} gap={theme.space.s8} note={props.lead}>
    {actions}
  </HappierModalCardFooterActions>;
  const ownLine = status && phoneSheet ? status : noteAction && phone ? noteAction
    : phoneSheet && props.lead ? <View style={{ alignSelf: 'center', maxWidth: '100%' }}>{props.lead}</View>
    : wideLead && leadFit.stacked ? <View testID="modal-card-footer:lead-line" style={{ alignSelf: 'flex-start', maxWidth: '100%' }}>{wideLead}</View>
    // Any phone footer is too narrow for a sentence beside its actions: the note takes its own line there, whole.
    : (phone || phoneSheet) && note && !noteAction ? note : null;
  const leadSlot = wideLead === null ? props.lead
    : leadFit.stacked ? <View ref={leadFit.roomRef} testID="modal-card-footer:lead-room" onLayout={leadFit.onRoomLayout} style={{ alignSelf: 'stretch' }} />
    : <View ref={leadFit.roomRef} testID="modal-card-footer:lead-room" onLayout={leadFit.onRoomLayout} style={{ flexDirection: 'row', overflow: 'hidden' }}>
        <View ref={leadFit.naturalRef} testID="modal-card-footer:lead-natural" onLayout={leadFit.onNaturalLayout} style={{ flexShrink: 0 }}>{wideLead}</View>
      </View>;
  if (ownLine) return <View style={{ gap: phoneSheet ? theme.space.s8 : theme.space.s12 }}>
    {ownLine}
    <HappierModalCardFooterActions phoneSheet={phoneSheet} gap={theme.space.s8}
      cancel={cancel} phoneCancel={props.phoneCancel}
      {...(wideLead && leadFit.stacked ? { note: leadSlot } : {})}>
      {actions}
    </HappierModalCardFooterActions>
  </View>;
  return <HappierModalCardFooterActions phoneSheet={phoneSheet} gap={theme.space.s8}
    cancel={cancel} phoneCancel={props.phoneCancel}
    note={leadSlot ?? status ?? noteAction ?? note}>
    {actions}
  </HappierModalCardFooterActions>;
}

/**
 * Every footer action stands at the footer's one control height (32 wide, a phone sheet's 44 from the frame's scope),
 * whatever size a sheet asks for (deploy-flow-final `.btn`); the lead beside them keeps its own.
 */
function FooterActionHeight(props: Readonly<{ children: React.ReactNode }>): React.ReactElement {
  return <RoundButtonSizeScope size="normal" presentation="uniform" fixed>{props.children}</RoundButtonSizeScope>;
}

/**
 * Whether a wide footer's lead sits beside the actions or above them: its natural width (measured while beside) against
 * the room the row leaves it (measured in either place), so it returns beside them once the footer widens again.
 */
function useWideLeadFit(subject: string | null) {
  const active = subject !== null;
  const [stacked, setStacked] = React.useState(false);
  // What took the line before was measured, not this: a failure's sentence never decides for the short lead after it.
  const [fitted, setFitted] = React.useState(subject);
  if (fitted !== subject) {
    setFitted(subject);
    setStacked(false);
  }
  const sizes = React.useRef({ natural: 0, room: 0 });
  const roomRef = React.useRef<View>(null);
  const naturalRef = React.useRef<View>(null);
  const decide = React.useCallback(() => {
    const { natural, room } = sizes.current;
    if (natural > 0 && room > 0) setStacked(natural > room + 0.5);
  }, []);
  const onRoomLayout = React.useCallback((event: LayoutChangeEvent) => {
    sizes.current.room = event.nativeEvent.layout.width;
    decide();
  }, [decide]);
  const onNaturalLayout = React.useCallback((event: LayoutChangeEvent) => {
    sizes.current.natural = event.nativeEvent.layout.width;
    decide();
  }, [decide]);
  React.useLayoutEffect(() => {
    if (!active || Platform.OS !== 'web') return;
    // React Native Web's onLayout arrives after paint. Measure each commit, including a loaded primary's new width.
    type WebView = Readonly<{ getBoundingClientRect?: () => Readonly<{ width: number }> }>;
    const room = (roomRef.current as WebView | null)?.getBoundingClientRect?.().width;
    const natural = (naturalRef.current as WebView | null)?.getBoundingClientRect?.().width;
    if (room === undefined) return;
    sizes.current = { room, natural: natural ?? sizes.current.natural };
    decide();
  });
  return { stacked: active && stacked, roomRef, naturalRef, onRoomLayout, onNaturalLayout };
}
