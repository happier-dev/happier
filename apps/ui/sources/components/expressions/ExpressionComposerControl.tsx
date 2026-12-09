import * as React from 'react';
import { View } from 'react-native';
import type { PortableComposerAttachmentV1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';

import { AgentInputContentPopover } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { ChromeGlyph } from '@/components/ui/icons/chromeGlyphInk';
import { t } from '@/text';

import {
  buildExpressionAttachment,
  type ComposeExpressionChoice,
} from './expressionChoice';
import { ExpressionPicker } from './ExpressionPicker';
import type { ExpressionInstalledPack } from './expressionCatalog';
import { useInstalledAssetPacks } from '@/components/store/catalog/storeAssetsInstalled';

/** A sticker or GIF is its own message; a custom emoji rides with the draft. */
export type ExpressionAttachmentDelivery = 'draft' | 'send';

export type ExpressionAttachmentHandler = (
  attachment: PortableComposerAttachmentV1,
  delivery: ExpressionAttachmentDelivery,
) => void;

/**
 * The composer's ☺ field tool: a quiet glyph that opens the Expression picker anchored to it (a sheet on a
 * phone). Unicode goes in at the caret; with an attachment handler, custom emoji join the draft and
 * stickers and GIFs send as their own message.
 */
export function ExpressionComposerControl(
  props: Readonly<{
    size: number;
    interactiveTargetEdgesPx?: React.ComponentProps<
      typeof IconButton
    >['interactiveTargetEdgesPx'];
    onInsertText: (text: string) => void;
    onExpressionAttachment?: ExpressionAttachmentHandler | null;
    installedPacks?: readonly ExpressionInstalledPack[];
  }>,
): React.ReactElement {
  const anchorRef = React.useRef<View>(null);
  const [open, setOpen] = React.useState(false);
  const storeInstalledPacks = useInstalledAssetPacks(open && props.installedPacks === undefined);
  const installedPacks = props.installedPacks ?? storeInstalledPacks;
  const close = React.useCallback(() => setOpen(false), []);
  const { onInsertText, onExpressionAttachment } = props;
  const onPick = React.useCallback(
    (choice: ComposeExpressionChoice) => {
      setOpen(false);
      if (choice.kind === 'unicode') {
        onInsertText(choice.emoji);
        return;
      }
      if (!onExpressionAttachment) return;
      const sticker =
        choice.kind === 'pack_asset' &&
        installedPacks.some(
          (pack) =>
            pack.packId === choice.packId && pack.pack.itemType === 'sticker',
        );
      const typeLabel =
        choice.kind === 'linked_gif'
          ? t('agentInput.expressions.typeGif')
          : sticker
            ? t('agentInput.expressions.typeSticker')
            : t('agentInput.expressions.typeEmoji');
      onExpressionAttachment(
        buildExpressionAttachment(choice, typeLabel),
        choice.kind === 'linked_gif' || sticker ? 'send' : 'draft',
      );
    },
    [onExpressionAttachment, onInsertText, installedPacks],
  );
  return (
    <View ref={anchorRef} collapsable={false}>
      <IconButton
        testID="agent-input-expression"
        icon={<ChromeGlyph name="smiley" size={16} />}
        accessibilityLabel={t('agentInput.expressions.open')}
        tooltip={t('agentInput.expressions.open')}
        tooltipHidden={open}
        hasPopup="dialog"
        expanded={open}
        variant="plain"
        size={props.size}
        interactiveTargetEdgesPx={props.interactiveTargetEdgesPx}
        onPress={() => setOpen((value) => !value)}
      />
      {/* Mounted only while open: a closed tool does no overlay or layout work. */}
      {open ? (
        <AgentInputContentPopover
          open={open}
          anchorRef={anchorRef}
          onRequestClose={close}
          scrollEnabled={false}
          testID="agent-input-expression-popover"
          // The composer popover owner's height cap: the picker keeps that one size for every tab and search.
          content={({ maxHeight }) => (
            <View
              style={{ height: maxHeight }}
            >
              <ExpressionPicker
                mode="compose"
                onPick={onPick}
                onClose={close}
                attachments={onExpressionAttachment != null}
                installedPacks={installedPacks}
              />
            </View>
          )}
        />
      ) : null}
    </View>
  );
}
