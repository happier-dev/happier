import * as React from 'react';
import { View } from 'react-native';
import type { PortableComposerAttachmentV1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';

import { AgentInputContentPopover } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { ChromeGlyph } from '@/components/ui/icons/chromeGlyphInk';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import {
  buildExpressionAttachment,
  resolveExpressionAttachmentDelivery,
  type ComposeExpressionChoice,
  type ExpressionAttachmentDelivery,
} from './expressionChoice';
import { ExpressionPicker } from './ExpressionPicker';
import type { ExpressionInstalledPack } from './expressionCatalog';

export type ExpressionAttachmentHandler = (
  attachment: PortableComposerAttachmentV1,
  delivery: ExpressionAttachmentDelivery,
) => void;

/**
 * The composer's ☺ field tool: a quiet glyph that opens the Expression picker anchored to it (a sheet on a
 * phone). Unicode goes in at the caret. Custom emoji join the draft. The composer chooses
 * whether stickers and GIFs join the draft or send as their own message.
 */
export function ExpressionComposerControl(
  props: Readonly<{
    size: number;
    /** The Account this composer sends to: its packs, GIF consent and recents. Omitted: the focused Account. */
    accountLifetime?: ServerAccountScopeLifetime | null;
    interactiveTargetEdgesPx?: React.ComponentProps<
      typeof IconButton
    >['interactiveTargetEdgesPx'];
    onInsertText: (text: string) => void;
    onExpressionAttachment?: ExpressionAttachmentHandler | null;
    mediaDelivery?: ExpressionAttachmentDelivery;
    installedPacks?: readonly ExpressionInstalledPack[];
    onSheetHeightChange?: (height: number) => void;
    /** The host's own open state, so another control can open the picker. Omitted: the tool keeps its own. */
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    /** The picker opens from the host's menu at this anchor; the tool draws no button of its own. */
    menuAnchorRef?: React.RefObject<View | null>;
  }>,
): React.ReactElement {
  const ownAnchorRef = React.useRef<View>(null);
  const [ownOpen, setOwnOpen] = React.useState(false);
  const anchorRef = props.menuAnchorRef ?? ownAnchorRef;
  const open = props.open ?? ownOpen;
  const setOpen = props.onOpenChange ?? setOwnOpen;
  const close = React.useCallback(() => setOpen(false), [setOpen]);
  const { onInsertText, onExpressionAttachment, mediaDelivery = 'send' } = props;
  const onPick = React.useCallback(
    (choice: ComposeExpressionChoice, delivery: ExpressionAttachmentDelivery) => {
      close();
      if (choice.kind === 'unicode') {
        onInsertText(choice.emoji);
        return;
      }
      if (!onExpressionAttachment) return;
      const typeLabel =
        choice.kind === 'linked_gif'
          ? t('agentInput.expressions.typeGif')
          : delivery === 'send'
            ? t('agentInput.expressions.typeSticker')
            : t('agentInput.expressions.typeEmoji');
      onExpressionAttachment(
        buildExpressionAttachment(choice, typeLabel, choice.kind === 'pack_asset' ? (delivery === 'send' ? 'sticker' : 'emoji') : undefined),
        resolveExpressionAttachmentDelivery(delivery, mediaDelivery),
      );
    },
    [close, mediaDelivery, onExpressionAttachment, onInsertText],
  );
  return (
    <View ref={props.menuAnchorRef ? undefined : ownAnchorRef} collapsable={false}>
      {props.menuAnchorRef ? null : <IconButton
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
        onPress={() => setOpen(!open)}
      />}
      {/* Mounted only while open: a closed tool does no overlay or layout work. */}
      {open ? (
        <AgentInputContentPopover
          open={open}
          anchorRef={anchorRef}
          onRequestClose={close}
          scrollEnabled={false}
          phonePresentation="sheet"
          onSheetHeightChange={props.onSheetHeightChange}
          header={{ title: t('agentInput.expressions.open'), placement: 'label' }}
          testID="agent-input-expression-popover"
          // The composer popover owner's height cap: the picker keeps that one size for every tab and search.
          content={({ maxHeight }) => (
            <View
              style={{ height: maxHeight }}
            >
              <ExpressionPicker
                mode="compose"
                accountLifetime={props.accountLifetime}
                onPick={onPick}
                onClose={close}
                attachments={onExpressionAttachment != null}
                showSeparateSendHint={mediaDelivery === 'send'}
                installedPacks={props.installedPacks}
              />
            </View>
          )}
        />
      ) : null}
    </View>
  );
}
