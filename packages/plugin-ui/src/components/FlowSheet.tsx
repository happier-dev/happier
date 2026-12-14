import { isHostedGuestRealm } from '@happier-dev/plugin-sdk/ui/client';
import type { ReactElement, ReactNode } from 'react';
import { View } from 'react-native';
import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import { HAPPIER_STACKED_FIELD_LAYOUT, HappierPageRowFieldLayoutContext } from '../presentation/layout/pageRowField.js';
import { HostedFlowSheet } from './HostedFlowSheet.js';
import { ModalHeader } from './ModalHeader.js';
import { usePluginTranslation } from './PluginUiProvider.js';
import { resolveAuthorText } from './resolveAuthorText.js';

export type FlowSheetProps = Readonly<{
  open: boolean;
  onOpenChange(open: boolean): void;
  title?: string;
  titleKey?: string;
  subtitle?: string;
  subtitleKey?: string;
  /** Flow step dots or a result line above the question. */
  headerTop?: ReactNode;
  /** Change for each step; the host fits the new step's content. */
  screenKey?: string;
  /** Typically ModalCardFooterActions with the flow's primary action. */
  footer?: ReactNode;
  children?: ReactNode;
  testID?: string;
}>;

/**
 * The host's md flow sheet with a question head, bounded body and pinned footer;
 * phones use the host's bottom sheet. Keep mounted while closed for exit motion.
 * A hosted guest document draws the same framed sheet as a modal dialog in its own
 * root. Without either, an open sheet renders its head, body and footer in place,
 * without modal focus containment or modal dismissal behavior.
 */
export function FlowSheet(props: FlowSheetProps): ReactElement | null {
  const host = useOptionalPluginUiPresentationHost();
  const translate = usePluginTranslation();
  const title = resolveAuthorText(translate, props.title, props.titleKey);
  const subtitle = resolveAuthorText(translate, props.subtitle, props.subtitleKey);
  // A flow sheet's body is one column of fields (DESIGN.md, Flow surfaces), so its selects span it as its text fields do.
  const children = <HappierPageRowFieldLayoutContext.Provider value={HAPPIER_STACKED_FIELD_LAYOUT}>{props.children}</HappierPageRowFieldLayoutContext.Provider>;
  if (host?.renderFlowSheet) return host.renderFlowSheet({ ...props, title, subtitle, children });
  if (isHostedGuestRealm()) return <HostedFlowSheet {...props} title={title} subtitle={subtitle}>{children}</HostedFlowSheet>;
  if (!props.open) return null;
  return <View testID={props.testID}>
    <ModalHeader presentation="question" title={title} subtitle={subtitle} top={props.headerTop}
      onClose={() => props.onOpenChange(false)} />
    {children}
    {props.footer}
  </View>;
}
