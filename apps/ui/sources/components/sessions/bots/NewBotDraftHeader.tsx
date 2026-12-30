import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { SessionBotFaceV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { useComposerTextValue } from '@/components/sessions/agentInput/composerTextStore';
import { useIsMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { useComposerKeyboardLayout } from '@/components/sessions/keyboardAvoidance/ComposerKeyboardContext';
import type { NewSessionBotCreationModel } from '@/components/sessions/new/hooks/newSessionScreenModelTypes';
import { Icon } from '@/components/ui/icons/Icon';
import {
  PageHeader,
  renderPageHeaderText,
} from '@/components/ui/layout/PageHeader';
import { motionTokens } from '@/components/ui/motion';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { PAGE_HEADER_MARK_SLOT_SIZE_PX } from '@/components/ui/layout/PageHeaderMarkSlot';
import { HAPPIER_PAGE_TEXT, HappierPressable, HappierShellTitleRowContext } from '@happier-dev/plugin-ui/presentation';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { t } from '@/text';

import { BotFacePicker, type BotFaceChangeHandler, type BotFacePickerStatus } from './BotFacePicker';
import { BOTS_GLYPH } from './botsGlyph';
import type { PortablePet } from './face/PortablePetFace';
import { SessionBotFace } from './face/SessionBotFace';

/**
 * The face the Bot will be born with stands on the name's own line at that line's height, and the purpose runs
 * flush left under both (owner 2026-11-11, New bot 02: a two-line mark slot left empty space above and below it).
 * The Bots glyph stands in only for a draft that carries no face seed.
 */
const BOT_DRAFT_GLYPH_SIZE_PX = HAPPIER_PAGE_TEXT.pageTitle.lineHeight;
const PURPOSE_LINE_HEIGHT_PX = HAPPIER_PAGE_TEXT.pageDescription.lineHeight;

/**
 * The New bot draft's identity (lab `b-new A/N`, D30): the page title IS the name field. Empty shows
 * the "New bot" placeholder and means the bot names itself; a typed name stays with the draft. While
 * the name is being edited the purpose line becomes the naming hint. It subscribes to the name store
 * itself, so typing re-renders this header and nothing above it.
 *
 * The composer's own actions (Start another, Delete draft, fold, close) end the purpose line, right over the card
 * they act on (owner 2026-12-17). Where the purpose cannot keep to one line beside them they end the name line
 * instead. Either way the name, purpose and card stack with no status row between them (owner 2026-12-15).
 */
export const NewBotDraftHeader = React.memo(function NewBotDraftHeader(
  props: Readonly<{
    botCreation: NewSessionBotCreationModel;
    /** The composer's trailing actions, drawn at the end of the purpose line, or of the name line when narrow. */
    actions?: React.ReactNode;
  }>,
) {
  const { theme } = useUnistyles();
  const name = useComposerTextValue(props.botCreation.nameStore);
  const [naming, setNaming] = React.useState(false);
  const setComposerInputFocused = useComposerKeyboardLayout()?.setComposerInputFocused;
  const handleNameFocus = React.useCallback(() => {
    setNaming(true);
    setComposerInputFocused?.(true);
  }, [setComposerInputFocused]);
  const handleNameCommit = React.useCallback(() => {
    setNaming(false);
    setComposerInputFocused?.(false);
  }, [setComposerInputFocused]);
  const reducedMotion = useReducedMotionPreference();
  // The sentence the page opens with never animates in; only a swap does.
  const swapped = React.useRef(false);
  if (naming) swapped.current = true;
  const actionsLine = useActionsBesidePurpose();
  const besidePurpose = props.actions != null && actionsLine.fits;
  const onSessionNameChange = props.botCreation.onSessionNameChange;
  const titleEditor = React.useMemo(
    () => ({
      value: name,
      placeholder: t('bots.name.placeholder'),
      accessibilityLabel: t('bots.name.label'),
      accessibilityHint: t('bots.name.hint'),
      onChangeText: onSessionNameChange,
      onFocus: handleNameFocus,
      // Enter and blur both end naming; the name is already in the draft.
      onCommit: handleNameCommit,
      testID: 'new-bot-name',
    }),
    [name, onSessionNameChange, handleNameFocus, handleNameCommit],
  );
  return (
    // It heads the composer, as a title row heads a pane: no page top above its name.
    <HappierShellTitleRowContext.Provider value>
    <View testID="new-bot-draft-header">
      <PageHeader
        title={name.trim() || t('bots.name.placeholder')}
        alwaysShowTitle
        titleEditor={titleEditor}
        // The composer's actions stay with its name on every width, never in a phone's navigation bar.
        actions={besidePurpose ? undefined : props.actions ?? undefined}
        actionsPlacement="page"
        // The purpose line and the naming hint swap in place, the new one fading in (lab `b-new` Motion,
        // `durationMs.base`). The first render and reduced motion place the sentence at once. The leaving line has no
        // exit animation: on web Reanimated plays it by moving the line's text into a clone, and a dock that only
        // hides (folded, another page) runs it too, so the line came back empty.
        description={
          <View style={stylesheet.purposeLine} onLayout={actionsLine.onRowLayout}>
            <Animated.View
              key={naming ? 'hint' : 'purpose'}
              style={stylesheet.purpose}
              onLayout={besidePurpose ? actionsLine.onPurposeLayout : undefined}
              entering={
                reducedMotion || !swapped.current
                  ? undefined
                  : FadeIn.duration(motionTokens.durationMs.base)
              }
            >
              {renderPageHeaderText({
                role: 'pageDescription',
                header: false,
                text: naming ? t('bots.name.hint') : t('bots.create.description'),
              })}
            </Animated.View>
            {besidePurpose ? (
              <View testID="new-bot-draft-purpose-actions" style={stylesheet.purposeActions}>
                {props.actions}
              </View>
            ) : null}
          </View>
        }
        titleLeading={
          <View testID="new-bot-draft-mark" style={stylesheet.mark}>
            {props.botCreation.face?.seed ? (
              <NewBotDraftFace
                face={props.botCreation.face}
                seed={props.botCreation.face.seed}
                onFaceChange={props.botCreation.onFaceChange}
                sizePx={BOT_DRAFT_GLYPH_SIZE_PX}
              />
            ) : (
              <Icon
                name={BOTS_GLYPH}
                size={BOT_DRAFT_GLYPH_SIZE_PX}
                color={theme.colors.text.secondary}
              />
            )}
          </View>
        }
      />
    </View>
    </HappierShellTitleRowContext.Provider>
  );
});

/**
 * Whether the actions can end the purpose line. They start there on a desktop width and leave it once the sentence
 * wraps beside them; the width it wrapped at is remembered, so only a wider line tries again.
 */
function useActionsBesidePurpose() {
  const narrowWindow = useIsMobileLayoutWidth();
  const [row, setRow] = React.useState<number | null>(null);
  const [wrapsAt, setWrapsAt] = React.useState(0);
  const rowRef = React.useRef<number | null>(null);
  const onRowLayout = React.useCallback((event: LayoutChangeEvent) => {
    rowRef.current = event.nativeEvent.layout.width;
    setRow(rowRef.current);
  }, []);
  const onPurposeLayout = React.useCallback((event: LayoutChangeEvent) => {
    const width = rowRef.current;
    // Text scaling grows the one line too, but never to the height of two.
    if (width !== null && event.nativeEvent.layout.height >= PURPOSE_LINE_HEIGHT_PX * 1.75) {
      setWrapsAt((current) => Math.max(current, width));
    }
  }, []);
  return {
    fits: !narrowWindow && (row === null || row > wrapsAt),
    onRowLayout,
    onPurposeLayout,
  };
}

type DraftFaceProps = Readonly<{
  face: SessionBotFaceV1 | null;
  seed: string;
  onFaceChange?: BotFaceChangeHandler;
  /** The pet a template carries, worn over `face`. */
  travellingPet?: PortablePet;
  status?: BotFacePickerStatus;
  /** The surface's own drawing of this face (a template's still one), instead of the draft's live face. */
  children?: React.ReactNode;
  /** The mark slot it fills: the page header's (default) or a row's (a template setup's "Your copy"). */
  size?: keyof typeof PAGE_HEADER_MARK_SLOT_SIZE_PX;
  /** A size set by the line it stands on (the New bot name line), instead of a mark slot. */
  sizePx?: number;
}>;

/** The face the Bot will be born with, as the page mark (lab `r6-shell-N`): press it to choose another. */
export function NewBotDraftFace(props: DraftFaceProps) {
  const { theme } = useUnistyles();
  const anchorRef = React.useRef<View | null>(null);
  const [open, setOpen] = React.useState(false);
  const facts = React.useMemo(() => ({ seed: props.seed, face: props.face }), [props.seed, props.face]);
  const faceSizePx = props.sizePx ?? PAGE_HEADER_MARK_SLOT_SIZE_PX[props.size ?? 'page'];
  const face = props.children ?? <SessionBotFace facts={facts} size={faceSizePx}
    testID="new-bot-draft-face" />;
  if (!props.onFaceChange) return face;
  return (
    <View ref={anchorRef} collapsable={false}>
      <HappierPressable
        testID="new-bot-draft-face-button"
        accessibilityRole="button"
        accessibilityLabel={t('bots.face.change')}
        hasPopup="dialog"
        expanded={open}
        onPress={() => setOpen(true)}
        style={(state) => [{ borderRadius: faceSizePx / 2 }, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
      >
        {face}
      </HappierPressable>
      <BotFacePicker
        open={open}
        anchorRef={anchorRef}
        onRequestClose={() => setOpen(false)}
        seed={props.seed}
        face={props.face}
        onChange={props.onFaceChange}
        travellingPet={props.travellingPet}
        status={props.status}
      />
    </View>
  );
}

const stylesheet = StyleSheet.create((theme) => ({
  mark: {
    position: 'relative',
  },
  purposeLine: {
    flexDirection: 'row',
    alignItems: 'center',
    columnGap: theme.space.s16,
  },
  purpose: { flexShrink: 1, minWidth: 0 },
  // The controls are taller than the sentence: they centre on its line without making it any taller.
  purposeActions: {
    height: PURPOSE_LINE_HEIGHT_PX,
    marginLeft: 'auto',
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
  },
}));
