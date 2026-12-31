import * as React from 'react';
import { View } from 'react-native';

import { HappierChevron } from '../presentation/collection/DisclosureChevron.js';
import { HappierSpinner } from '../presentation/feedback/Spinner.js';
import { Button, PluginUiBusyLabelContext, PluginUiButtonFillContext } from './Button.js';
import { Row } from './Layout.js';
import { Menu, type MenuGroup, type MenuItem } from './Overlay.js';
import { usePluginTheme, usePluginTranslation } from './PluginUiProvider.js';

/**
 * How an agent action launches when its main face is pressed (owner ruling 2026-11-07, "Agent actions: one shared
 * flow"). `start` runs it in the background with the action's prompt, Profile, placement and checkout; `review` opens
 * the same New Session composer as Ask, prefilled, so the person edits and sends.
 */
export type AgentActionLaunchMode = 'start' | 'review';

export type AgentActionButtonProps = Readonly<{
  /** The action in the person's words ("Fix with Claude"). */
  title: string;
  titleKey?: string;
  /** The action's own name when `title` adds who it starts with; it names the chevron ("Fix options"). */
  actionName?: string;
  /** Why "Start now" cannot run this action (it names no task); the row stays, disabled, with this reason. */
  startUnavailableReason?: string;
  /** The caller's refusal to launch in either mode. */
  launchDisabledReason?: string | undefined;
  /** The action's configured launch mode, used by the main press. */
  launchMode: AgentActionLaunchMode;
  /** One launch, in the mode the person chose: the main press passes `launchMode`, the chevron the other one. */
  onLaunch(mode: AgentActionLaunchMode): void;
  /** Optional main press when the menu still needs explicit launch choices. */
  onPress?: () => void;
  /** Opens this action's record where it is edited. Without it the chevron offers no Edit row. */
  onEdit?: () => void;
  /** Rows about this action that follow Edit in its own group (what starts it by itself). */
  editDestinations?: readonly MenuItem[];
  /** Where else this same action can go (a running Session), as rows right after its two launches. */
  destinations?: readonly MenuItem[];
  /** Other work the menu also offers, each group parted from this action's own choices. */
  groups?: readonly MenuGroup[];
  onSelectDestination?: (id: string) => void;
  /** Draw the groups' headings (default); a lone destination row can say what it does itself. */
  showGroupLabels?: boolean;
  /** The chevron's menu opened or closed, for a caller that reads its destinations only while it is open. */
  onMenuOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  /**
   * The launch is not ready yet (its actions are still loading): the face keeps its words and reads busy to assistive
   * technology, the caret shows the spinner, and neither press runs until it settles, so the control never looks dead.
   */
  pending?: boolean;
  /** A phone's band: the main face gives up width first and ends in "…". */
  compact?: boolean;
  /** `secondary` where the page already has a primary action (Deploy on an Environment); an action stays one control either way. */
  emphasis?: 'primary' | 'secondary';
}>;

const START_ID = 'agent-action:start';
const REVIEW_ID = 'agent-action:review';
const EDIT_ID = 'agent-action:edit';

/**
 * The one agent-action control: a split button whose face launches in the action's own mode and whose chevron offers
 * "Start now", "Add instructions…", the caller's other destinations and, parted from them, "Edit action…". Triage, Deployments,
 * Workflow Runs, Projects and plugins draw this one control rather than their own split, so the words, the order and
 * the two launch modes cannot drift between features. It decides nothing about the launch itself: the caller's
 * owner resolves prompt, Profile, placement and checkout for the mode it is handed.
 */
export function AgentActionButton(
  props: AgentActionButtonProps,
): React.ReactElement {
  const text = usePluginTranslation();
  const theme = usePluginTheme();
  const [open, setOpen] = React.useState(false);
  const face = props.emphasis ?? 'primary';
  const { onMenuOpenChange } = props;
  const setMenuOpen = React.useCallback(
    (next: boolean) => {
      setOpen(next);
      onMenuOpenChange?.(next);
    },
    [onMenuOpenChange],
  );
  const optionsLabel = text(
    'happier.plugin-ui.agentAction.options',
    '{action} options',
    { action: props.actionName ?? props.title },
  );
  const launchRefusal = props.launchDisabledReason === undefined ? {} : { disabled: true, disabledReason: props.launchDisabledReason };
  const items: readonly MenuItem[] = [
    {
      id: START_ID,
      icon: 'run',
      label: text('happier.plugin-ui.agentAction.startNow', 'Start now'),
      ...(props.startUnavailableReason === undefined
        ? {}
        : { disabled: true, subtitle: props.startUnavailableReason }),
      ...launchRefusal,
    },
    {
      id: REVIEW_ID,
      icon: 'edit',
      ...launchRefusal,
      label: text(
        'happier.plugin-ui.agentAction.addInstructions',
        'Add instructions…',
      ),
    },
    ...(props.destinations ?? []),
  ];
  const editLabel = text('happier.plugin-ui.agentAction.edit', 'Edit action…');
  const groups: readonly MenuGroup[] = [
    ...(props.onEdit === undefined && !props.editDestinations?.length
      ? []
      : [{ id: EDIT_ID, accessibilityLabel: editLabel, showLabel: false, items: [
          ...(props.onEdit === undefined ? [] : [{ id: EDIT_ID, icon: 'settings' as const, label: editLabel }]),
          ...(props.editDestinations ?? []),
        ] }]),
    ...(props.groups ?? []),
  ];
  const select = (id: string) => {
    setMenuOpen(false);
    if (id === START_ID) props.onLaunch('start');
    else if (id === REVIEW_ID) props.onLaunch('review');
    else if (id === EDIT_ID) props.onEdit?.();
    else props.onSelectDestination?.(id);
  };
  const ink = face === 'primary' ? theme.colors.onAccent : theme.colors.text;
  const mainFace = (
    <PluginUiBusyLabelContext.Provider value={props.pending === true}>
      <Button
        {...(props.titleKey === undefined ? {} : { titleKey: props.titleKey })}
        title={props.title}
        variant={face}
        size="small"
        joinedEdge="end"
        {...(props.compact === true ? { singleLine: true } : {})}
        disabled={props.disabled === true || props.launchDisabledReason !== undefined}
        disabledReason={props.launchDisabledReason}
        busy={props.pending === true}
        onPress={props.onPress ?? (() => props.onLaunch(props.launchMode))}
      />
    </PluginUiBusyLabelContext.Provider>
  );
  return (
    <Row
      align="center"
      style={props.compact === true ? COMPACT_SPLIT_STYLE : SPLIT_STYLE}
    >
      {props.compact === true ? (
        // A phone's split takes the width its column gives it (stacked controls read at one width); the face grows
        // and the chevron keeps its size. In a row that sizes it to its content this changes nothing.
        <View style={COMPACT_FACE_STYLE}>
          <PluginUiButtonFillContext.Provider value>{mainFace}</PluginUiButtonFillContext.Provider>
        </View>
      ) : mainFace}
      <Menu
        open={open}
        onOpenChange={setMenuOpen}
        trigger={optionsLabel}
        triggerAccessibilityLabel={optionsLabel}
        triggerAppearance={face === 'primary' ? 'primary' : 'control'}
        triggerSize="small"
        triggerJoinedEdge="start"
        triggerContent={
          props.pending === true ? <HappierSpinner size={12} color={ink} /> : <HappierChevron direction="down" size={12} color={ink} />
        }
        disabled={props.disabled === true}
        triggerBusy={props.pending === true && props.launchDisabledReason === undefined}
        sheet={{ title: props.actionName ?? props.title }}
        items={items}
        {...(groups.length === 0 ? {} : { groups, showGroupLabels: props.showGroupLabels ?? true })}
        onSelect={select}
      />
    </Row>
  );
}

/** A hairline of the page between the split's two presses. */
const SPLIT_STYLE = Object.freeze({ gap: 1 });
/** The compact face's box: it grows into room the split is given and gives it up first. */
const COMPACT_FACE_STYLE = Object.freeze({ flexGrow: 1, flexShrink: 1, minWidth: 0 });
/** On a phone the main face takes the row's room and gives it up first. */
const COMPACT_SPLIT_STYLE = Object.freeze({
  gap: 1,
  flexShrink: 1,
  minWidth: 0,
});
