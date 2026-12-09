import { createContext, useCallback, useContext, useMemo, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';

import type { HappierStyleProp } from '../portableTypes.js';
import { useOptionalHappierUiAccessibility } from '../../environment/context.js';
import { happierHoverPaintTransitionStyle } from '../interaction/pressFeedback.js';
import { HappierRowActionRevealSlot } from './RowActionRevealSlot.js';

const RowInteractionContext = createContext<Readonly<{ hovered: boolean; actionsRevealed: boolean | null; trailingValueHidden: boolean }>>({
  hovered: false, actionsRevealed: null, trailingValueHidden: false,
});

/** Owns the existing row frame's pointer state; its content does not depend on pointer movement. */
export function ListItemFrame({ hoverEnabled, hoverFill, restingFill, actionsRevealed, replaceTrailingValue, overrideStyle, ...props }:
  ComponentProps<typeof View> & Readonly<{
    hoverEnabled: boolean;
    hoverFill?: string;
    restingFill?: string;
    actionsRevealed: boolean | null;
    replaceTrailingValue: boolean;
    overrideStyle?: HappierStyleProp;
  }>): ReactElement {
  const [hovered, setHovered] = useState(false);
  const reducedMotion = useOptionalHappierUiAccessibility()?.reducedMotion === true;
  const trailingValueHidden = replaceTrailingValue && (actionsRevealed === true || hovered);
  const effectiveActionsRevealed = actionsRevealed === null ? null : actionsRevealed || hovered;
  const interactionContext = useMemo(() => ({
    hovered,
    trailingValueHidden,
    actionsRevealed: effectiveActionsRevealed,
  }), [hovered, trailingValueHidden, effectiveActionsRevealed]);
  const handleMouseEnter = useCallback(() => setHovered(true), []);
  const handleMouseLeave = useCallback(() => setHovered(false), []);
  return <RowInteractionContext.Provider value={interactionContext}>
    <View {...props} {...(hoverEnabled ? {
      onMouseEnter: handleMouseEnter,
      onMouseLeave: handleMouseLeave,
    } : {})} style={[
      props.style,
      restingFill === undefined ? undefined : { backgroundColor: hovered && hoverFill !== undefined ? hoverFill : restingFill },
      // The pointer's fill: in at once, out over the shared hover fade; selection follows the same timing.
      restingFill === undefined ? undefined : happierHoverPaintTransitionStyle(hovered, reducedMotion),
      overrideStyle,
    ]} />
  </RowInteractionContext.Provider>;
}

/** Whether the pointer is over the row whose frame holds this content (a list row's rule steps aside for its fill). */
export function useHappierListRowHovered(): boolean {
  return useContext(RowInteractionContext).hovered;
}

/** Hide the value visually while the overflow occupies the same edge, retaining its layout. */
export function ListItemTrailingValue(props: Readonly<{ children: ReactNode }>): ReactElement {
  const { trailingValueHidden } = useContext(RowInteractionContext);
  return <View style={trailingValueHidden ? { opacity: 0 } : undefined}>{props.children}</View>;
}

/** A precise pointer reveals the row's overflow without rebuilding its content. */
export function HappierRowActionsReveal(props: Readonly<{ children: ReactNode }>): ReactElement {
  const { actionsRevealed } = useContext(RowInteractionContext);
  return actionsRevealed === null ? <>{props.children}</>
    : <HappierRowActionRevealSlot revealed={actionsRevealed}>{props.children}</HappierRowActionRevealSlot>;
}

export function ListItemOverlayActions(props: Readonly<{ held: boolean; precisePointer: boolean; children: ReactNode }>): ReactElement {
  const { hovered } = useContext(RowInteractionContext);
  return <HappierRowActionRevealSlot revealed={props.held || (props.precisePointer && hovered)}>
    {props.children}
  </HappierRowActionRevealSlot>;
}
