import type { ReactElement, ReactNode } from 'react';

import { HappierModalHeader, type HappierModalHeaderPresentation } from '../presentation/layout/ModalHeader.js';
import { IconButton } from './Button.js';
import { Icon } from './Icon.js';
import { usePluginTranslation } from './PluginUiProvider.js';
import { resolveAuthorText } from './resolveAuthorText.js';

export type ModalHeaderProps = Readonly<{
  /** `question`: a flow sheet's head, the step's question centred with its lead under it. Absent, the title band. */
  presentation?: HappierModalHeaderPresentation;
  /** `question` only: above the title (your flow's `HappierStepDots kind="flow"`, a `HappierFlowResultLine`). */
  top?: ReactNode;
  /** The dialog's name ("Link a pull request"). */
  title?: string;
  titleKey?: string;
  /** One line saying what it is for or what it acts on. */
  subtitle?: string;
  subtitleKey?: string;
  /** A leading identity mark (your `BrandMark`, an avatar). */
  leading?: ReactNode;
  /** Context controls beside the title (a target chip, a filter); they move beneath it on a phone. */
  actions?: ReactNode;
  /** Draws the close control. */
  onClose?: () => void;
  /** Overrides the host's "Close" for the close control's accessible name. */
  closeAccessibilityLabel?: string;
  /** The dialog is on a phone (a narrow card): the title keeps its row and the actions move beneath. */
  compact?: boolean;
  testID?: string;
}>;

/**
 * The title band Happier's own dialogs and sheets draw: title and subtitle, optional actions, close.
 * On a compact card with actions it recomposes the same way the host's does.
 */
export function ModalHeader(props: ModalHeaderProps): ReactElement | null {
  const translate = usePluginTranslation();
  const title = resolveAuthorText(translate, props.title, props.titleKey);
  const subtitle = resolveAuthorText(translate, props.subtitle, props.subtitleKey);
  return (
    <HappierModalHeader
      presentation={props.presentation}
      top={props.top}
      leading={props.leading}
      title={title}
      subtitle={subtitle}
      actions={props.actions}
      close={
        props.onClose ? (
          <ModalHeaderClose
            onClose={props.onClose}
            accessibilityLabel={props.closeAccessibilityLabel}
            testID={props.testID ? `${props.testID}-close` : undefined}
          />
        ) : null
      }
      compact={props.compact}
      testID={props.testID}
      titleTestID={props.testID ? `${props.testID}-title` : undefined}
      subtitleTestID={props.testID ? `${props.testID}-subtitle` : undefined}
    />
  );
}

/** The header's close control, for a frame that pins it apart from a head that scrolls (a hosted phone sheet). */
export function ModalHeaderClose(props: Readonly<{ onClose(): void; accessibilityLabel?: string; testID?: string }>): ReactElement {
  const translate = usePluginTranslation();
  return (
    <IconButton
      accessibilityLabel={props.accessibilityLabel ?? translate('happier.plugin-ui.modalHeader.close', 'Close')}
      icon={<Icon name="close" tone="secondary" />}
      testID={props.testID}
      onPress={props.onClose}
    />
  );
}
