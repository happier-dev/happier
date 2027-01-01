import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { View } from 'react-native';
import {
  HappierModalCardFooterActions,
  resolveHappierModalCardFooterNoteLines,
  type HappierModalCardFooterNote,
} from '../presentation/interaction/ModalCardFooterActions.js';
import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import type { PluginActionExecution } from '../actionSettlement/index.public.js';
import { ActionFailure } from './ActionFailure.js';
import { Button, PluginUiPhoneSheetActionContext } from './Button.js';
import { Icon, type IconName } from './Icon.js';
import { Text } from './Text.js';
import { usePluginUiSurfaceBridge } from './surfaceBridge.js';
import { usePluginTheme, usePluginTranslation } from './PluginUiProvider.js';

export type ModalCardFooterActionsProps = Readonly<{
  /** `bordered`: the way back is as clear as the step forward, and a phone's footer keeps it too. */
  cancel?: Readonly<{ onPress: () => void; testID?: string; disabled?: boolean; bordered?: boolean }>;
  cancelLabel?: string;
  /**
   * What the primary waits on, or its refusal (`noteTone: 'danger'`, announced as it appears), in full beside it. Two
   * short lines (a cost over "Cancel any time") stack beside the actions and join into one line on a phone sheet.
   */
  note?: HappierModalCardFooterNote | null;
  /** Leads a quiet note that says what the flow keeps to (a lock before what stays private). A refusal has no mark. */
  noteIcon?: IconName;
  /** Keep a settled Action's reason and details beside the primary action. */
  failure?: Extract<PluginActionExecution, { status: 'error' | 'outcomeUnknown' }>;
  noteTone?: 'secondary' | 'danger';
  noteTestID?: string;
  /** Snapshot the form's unsaved input when its containing setup is moved to another Machine. */
  captureDraft?: () => unknown;
  children?: ReactNode;
}>;

/**
 * The shared short-card footer, bound to the containing host sheet and plugin copy. Inside a host card that offers its
 * footer, the actions stand there, pinned beside the card's edge; elsewhere they end the body.
 */
export function ModalCardFooterActions(props: ModalCardFooterActionsProps) {
  const theme = usePluginTheme();
  const translate = usePluginTranslation();
  const host = useOptionalPluginUiPresentationHost();
  const usePhoneSheet = host?.useModalCardPhoneSheet ?? useFramePhoneSheet;
  const phoneSheet = usePhoneSheet();
  const useFooterSlot = host?.useModalCardFooterSlot ?? useNoFooterSlot;
  const footerSlot = useFooterSlot();
  // The host card's footer is outside this surface's tree: the surface's own context goes along with the actions.
  const bridge = usePluginUiSurfaceBridge();
  const refusal = props.failure !== undefined || props.noteTone === 'danger';
  const noteLines = resolveHappierModalCardFooterNoteLines(props.note, phoneSheet);
  const noteIcon = refusal ? undefined : props.noteIcon;
  const lines = noteLines.map((line) => <Text key={line} variant="meta" tone={refusal ? 'danger' : 'muted'}
    {...(noteLines.length > 1 ? { numberOfLines: 1 } : {})}>{line}</Text>);
  const note = props.failure || noteLines.length > 0 ? <View testID={props.noteTestID} role={refusal ? 'alert' : undefined}
    accessibilityLiveRegion={refusal ? 'assertive' : undefined} aria-live={refusal ? 'assertive' : undefined}>
    {props.failure ? <ActionFailure execution={props.failure} />
      : noteIcon === undefined ? lines : <View style={[NOTE_ROW, phoneSheet ? NOTE_ROW_CENTERED : null, { gap: theme.spacing.small }]}>
        <Icon name={noteIcon} size="small" tone="secondary" />
        <View style={NOTE_LINES}>{lines}</View>
      </View>}
  </View> : null;
  const { bordered = false, ...cancel } = props.cancel ?? {};
  const actions = <PluginUiPhoneSheetActionContext.Provider value={phoneSheet}><HappierModalCardFooterActions phoneSheet={phoneSheet} gap={theme.spacing.small} phoneCancel={bordered}
    cancel={props.cancel ? <Button {...cancel} onPress={props.cancel.onPress} variant={bordered ? 'secondary' : 'plain'}
      title={props.cancelLabel ?? translate('happier.plugin-ui.common.cancel', 'Cancel')} /> : null}
    note={note}>
    {props.children}
  </HappierModalCardFooterActions></PluginUiPhoneSheetActionContext.Provider>;
  // A phone sheet's actions fill its width, so the note takes its own line above them instead of being dropped.
  const footer = note && phoneSheet ? <View style={{ gap: theme.spacing.small }}>{note}{actions}</View> : actions;
  // The slot holds the latest footer; it renders apart from this form, so republishing never re-renders the form.
  useEffect(() => { footerSlot?.(bridge(footer), props.captureDraft); });
  useEffect(() => () => footerSlot?.(null), [footerSlot]);
  return footerSlot ? null : footer;
}

const NOTE_ROW = { flexDirection: 'row', alignItems: 'center' } as const;
// A phone's note stands over actions as wide as the sheet.
const NOTE_ROW_CENTERED = { justifyContent: 'center' } as const;
const NOTE_LINES = { flexShrink: 1, minWidth: 0 } as const;

/**
 * A sheet frame that plugin-ui draws itself (a hosted guest's `HostedFlowSheet`) says here whether it is a phone's
 * bottom sheet, as the app's modal card says it through the presentation host.
 */
export const ModalCardPhoneSheetContext = createContext(false);
function useFramePhoneSheet() { return useContext(ModalCardPhoneSheetContext); }
function useNoFooterSlot(): ((footer: ReactNode | null, captureDraft?: () => unknown) => void) | null { return null; }
