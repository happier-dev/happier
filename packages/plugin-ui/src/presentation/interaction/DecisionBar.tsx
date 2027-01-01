import type { ComponentType } from 'react';
import { FooterActionsLayout } from './ModalCardFooterActions.js';
import type { HappierPressableProps } from './Pressable.js';

export type HappierDecisionAction = Readonly<{
  label: string;
  onPress: () => unknown;
  disabled?: boolean;
  busy?: boolean;
  accessibilityHint?: string;
  testID?: string;
  controlRef?: HappierPressableProps['controlRef'];
}>;

/** Runtime leaves only: the decision bar owns their order, availability and layout. */
export type HappierDecisionButtonProps = HappierDecisionAction & Readonly<{
  emphasis: 'primary' | 'secondary' | 'plain';
  size: 'normal' | 'small';
}>;

export type HappierDecisionBarProps = Readonly<{
  approve?: HappierDecisionAction;
  /** A second way to approve with a wider consequence ("Always in happier"); drawn beside the primary. */
  alternative?: HappierDecisionAction;
  reject?: HappierDecisionAction;
  /** Supplied only when the caller's consent contract offers dismissal or cancellation. */
  dismiss?: HappierDecisionAction;
  disabled?: boolean;
  busy?: boolean;
  /** `row`: short answers that share one line on a phone too, however many; a word too long for it still wraps. */
  layout?: 'inline' | 'stacked' | 'row';
  compact?: boolean;
  /** On a compact line a plain refusal keeps its own width and the primary takes the rest. */
  primaryFills?: boolean;
  size?: 'normal' | 'small';
  Button: ComponentType<HappierDecisionButtonProps>;
  testID?: string;
}>;

export function HappierDecisionBar(props: HappierDecisionBarProps) {
  const { Button, size = 'normal', layout = 'inline' } = props;
  const actions = [
    { kind: 'dismiss', action: props.dismiss, emphasis: 'plain' },
    { kind: 'reject', action: props.reject, emphasis: 'secondary' },
    { kind: 'alternative', action: props.alternative, emphasis: 'secondary' },
    { kind: 'approve', action: props.approve, emphasis: 'primary' },
  ] as const;
  const busy = props.busy === true || actions.some(({ action }) => action?.busy === true);
  if (!actions.some(({ action }) => action !== undefined)) return null;

  return <FooterActionsLayout testID={props.testID}
    gap={size === 'small' ? 8 : 12}
    phoneSheet={layout === 'stacked'}
    preservePhoneActionOrder={!props.approve}
    wrapping={props.compact && layout === 'row' ? 'fillRow' : props.compact && props.approve !== undefined ? props.primaryFills ? 'fillLast' : 'fillPair' : 'fit'}
    actions={actions.flatMap(({ kind, action, emphasis }) => {
      if (!action) return [];
      const disabled = props.disabled === true || busy || action.disabled === true;
      return [{
        key: kind,
        action: <Button {...action} emphasis={emphasis} size={size} disabled={disabled}
          onPress={() => disabled ? undefined : action.onPress()} />,
      }];
    })} />;
}
