import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import {
  EDITOR_ACCESSORY_KEY_SIZE,
  EditorAccessoryChip,
  EditorAccessoryKeyRow,
} from '@/components/ui/code/editor/chrome/EditorAccessoryBar';
import {
  DropdownMenu,
  type DropdownMenuItem,
} from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { LinkBubbleEditInput } from '@/components/ui/linkBubble/LinkBubbleEditInput';
import {
  MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS,
  Popover,
  type PopoverAnchor,
} from '@/components/ui/popover';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Text } from '@/components/ui/text/Text';
import { hapticsLight } from '@/components/ui/theme/haptics';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { applyMarkdownLinkHref } from '@/components/ui/markdown/editor/linkBubble/useMarkdownLinkBubble';
import type {
  MarkdownEditorCommand,
  MarkdownEditorController,
  MarkdownSelectionState,
} from '@/components/ui/markdown/editor/markdownEditorTypes';
import { t } from '@/text';

import {
  buildMarkdownFormattingCommands,
  MARKDOWN_IDLE_SELECTION_STATE,
  resolveMarkdownTextBlockCommand,
} from './markdownFormattingCommands';

const PARAGRAPH_ID = 'paragraph';
const BUBBLE_PORTAL_OPTIONS = { ...MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS, sizeToContent: true } as const;

export type MarkdownSelectionBubbleProps = Readonly<{
  controller: MarkdownEditorController;
  open: boolean;
  anchor: Extract<PopoverAnchor, { kind: 'rect' }>;
  onRequestClose: () => void;
  /** The editor: pressing or focusing it (a key's command hands focus back) never counts as leaving the bubble. */
  interactionBoundaryRef?: React.RefObject<unknown>;
  testID?: string;
}>;

/**
 * The formatting bubble over a text selection in a document editor (polish lab §4): the block type
 * (Text, headings, lists, quote, code block) as a menu, then the marks and a link. It reads the same
 * command list as the toolbar (`buildMarkdownFormattingCommands`) and drives the editor only through the
 * controller, so it is identical wherever the surface reports a selection.
 */
export const MarkdownSelectionBubble = React.memo(
  function MarkdownSelectionBubble(props: MarkdownSelectionBubbleProps) {
    const { controller, open, testID } = props;
    const [view, setView] = React.useState<'keys' | 'link'>('keys');
    React.useEffect(() => {
      if (!open) setView('keys');
    }, [open]);

    return (
      <Popover
        open={open}
        anchor={props.anchor}
        placement="bottom"
        gap={6}
        maxWidthCap={420}
        onRequestClose={props.onRequestClose}
        backdrop={{ enabled: false }}
        // A press in the document should move the caret, not only close the bubble.
        consumeOutsidePointerDown={false}
        interactionBoundaryRef={props.interactionBoundaryRef}
        // The bubble hugs its keys and hangs from the selection's start.
        portal={BUBBLE_PORTAL_OPTIONS}
        minWidth={0}
      >
        {() => (
          <View
            testID={testID ? `${testID}:surface` : undefined}
            collapsable={false}
          >
            <FloatingOverlay scrollEnabled={false} surfaceChrome="theme">
              <MarkdownSelectionBubbleBody
                controller={controller}
                view={view}
                onViewChange={setView}
                testID={testID}
              />
            </FloatingOverlay>
          </View>
        )}
      </Popover>
    );
  },
);

function MarkdownSelectionBubbleBody(
  props: Readonly<{
    controller: MarkdownEditorController;
    view: 'keys' | 'link';
    onViewChange: (view: 'keys' | 'link') => void;
    testID?: string;
  }>,
) {
  const { controller, testID, onViewChange } = props;
  const { theme } = useUnistyles();
  const [selection, setSelection] = React.useState<MarkdownSelectionState>(
    MARKDOWN_IDLE_SELECTION_STATE,
  );
  React.useEffect(
    () => controller.subscribeSelection(setSelection),
    [controller],
  );
  const commands = React.useMemo(() => buildMarkdownFormattingCommands(), []);
  const marks = React.useMemo(
    () => commands.filter((entry) => entry.group === 'mark'),
    [commands],
  );
  const blocks = React.useMemo(
    () => commands.filter((entry) => entry.group === 'block'),
    [commands],
  );
  const [blockMenuOpen, setBlockMenuOpen] = React.useState(false);

  const run = React.useCallback(
    (command: MarkdownEditorCommand) => {
      hapticsLight();
      controller.runCommand(command);
    },
    [controller],
  );

  const activeBlock = blocks.find((entry) => entry.isActive(selection)) ?? null;
  const activeBlockId = activeBlock?.id ?? PARAGRAPH_ID;
  const blockItems = React.useMemo<ReadonlyArray<DropdownMenuItem>>(() => {
    const glyph = (name: IconName) => <Icon name={name} size={16} color={theme.colors.text.secondary} />;
    return [
      { id: PARAGRAPH_ID, title: t('markdownEditorToolbar.paragraph'), icon: glyph('text-t') },
      ...blocks.map((entry) => ({ id: entry.id, title: entry.label, icon: glyph(entry.icon) })),
    ].map((item) => ({
      ...item,
      checked: item.id === activeBlockId,
      testID: testID ? `${testID}:block:${item.id}` : undefined,
    }));
  }, [activeBlockId, blocks, testID, theme.colors.text.secondary]);

  const onSelectBlock = React.useCallback(
    (id: string) => {
      // Choosing the line's current type changes nothing; Text undoes the current type.
      if (id === activeBlockId) return;
      if (id === PARAGRAPH_ID) {
        const command = resolveMarkdownTextBlockCommand(commands, selection);
        if (command) run(command);
        return;
      }
      const entry = blocks.find((candidate) => candidate.id === id);
      if (entry) run(entry.command);
    },
    [activeBlockId, blocks, commands, run, selection],
  );

  if (props.view === 'link') {
    return (
      <LinkBubbleEditInput
        initialHref={selection.linkHref ?? ''}
        onSave={(href) => {
          applyMarkdownLinkHref(controller, href);
          onViewChange('keys');
        }}
        onCancel={() => onViewChange('keys')}
        testID={testID ? `${testID}:link-input` : undefined}
      />
    );
  }

  return (
    <View style={styles.row}>
      <DropdownMenu
        open={blockMenuOpen}
        onOpenChange={setBlockMenuOpen}
        items={blockItems}
        selectedId={activeBlockId}
        onSelect={onSelectBlock}
        placement="bottom"
        matchTriggerWidth={false}
        trigger={({ open, toggle }) => (
          <HappierPressable
            testID={testID ? `${testID}:block` : undefined}
            accessibilityRole="button"
            accessibilityLabel={t('markdownEditorToolbar.blockType')}
            accessibilityState={{ expanded: open }}
            onPress={toggle}
            style={({ pressed }) => [
              styles.blockTrigger,
              pressed ? styles.pressed : null,
            ]}
          >
            <Text
              variant="body"
              numberOfLines={1}
              style={{ color: theme.colors.text.primary }}
            >
              {activeBlock?.label ?? t('markdownEditorToolbar.paragraph')}
            </Text>
            <Icon
              name="caret-down"
              size={12}
              color={theme.colors.text.tertiary}
            />
          </HappierPressable>
        )}
      />
      <View
        style={[
          styles.separator,
          { backgroundColor: theme.colors.border.default },
        ]}
      />
      <EditorAccessoryKeyRow
        accessibilityLabel={t('markdownEditorToolbar.formatting')}
      >
        {marks.map((entry) => (
          <EditorAccessoryChip
            key={entry.id}
            testID={testID ? `${testID}:${entry.id}` : undefined}
            icon={entry.icon}
            label={entry.label}
            selected={entry.isActive(selection)}
            onPress={() => run(entry.command)}
          />
        ))}
        <EditorAccessoryChip
          testID={testID ? `${testID}:link` : undefined}
          icon="link"
          label={t('markdownEditorToolbar.link')}
          selected={selection.isLinkActive}
          onPress={() => onViewChange('link')}
        />
      </EditorAccessoryKeyRow>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    padding: theme.space.s4,
  },
  blockTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    paddingHorizontal: theme.space.s8,
    // As tall as the keys beside it, so the whole trigger is the target.
    height: EDITOR_ACCESSORY_KEY_SIZE,
    borderRadius: theme.borderRadius.sm,
  },
  pressed: {
    opacity: motionTokens.press.opacity,
  },
  separator: {
    width: 1,
    height: theme.space.s16,
  },
}));
