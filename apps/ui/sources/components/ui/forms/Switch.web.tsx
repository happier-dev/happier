import * as React from 'react';
import type { SwitchProps } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HappierSwitch, type HappierSwitchProps } from '@happier-dev/plugin-ui/presentation';

import { ITEM_ROW_SWITCH, useItemRowAccessibleName, useItemRowOwnsSwitch } from '@/components/ui/lists/ItemRowAccessibleName';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { resolveAppSwitchPaint } from './switchPaint';

export type AppSwitchProps = SwitchProps & {
    compact?: boolean;
    /** Unknown value: reserve the control box without drawing or exposing a switch. */
    pending?: boolean;
    /** How far the switch's hit area may reach past it on each side (the shared hit-area owner's reach). */
    hitReach?: HappierSwitchProps['hitReach'];
};

/**
 * Happier core's web switch: the shared `HappierSwitch` (which the plugin `Toggle` also renders) in
 * the theme's switch colours. This adapter owns only app facts — the colour tokens, the enclosing
 * row's accessible name and the reduced-motion preference.
 */
/** Hand the shared control's focusable instance to a forwarded ref (focus return after a transient surface). */
function useForwardedControlRef<T>(ref: React.ForwardedRef<T>) {
    return React.useCallback((instance: unknown) => {
        if (typeof ref === 'function') ref(instance as T | null);
        else if (ref) ref.current = instance as T | null;
    }, [ref]);
}

export const Switch = React.forwardRef<unknown, AppSwitchProps>(function Switch(
    { value, disabled, onValueChange, style, compact, hitReach, pending = false, ...rest },
    ref,
) {
    const controlRef = useForwardedControlRef(ref);
    const { theme } = useUnistyles();
    const paint = resolveAppSwitchPaint(theme);
    const rowAccessibleName = useItemRowAccessibleName();
    const rowOwnsSwitch = useItemRowOwnsSwitch();
    const reducedMotion = useReducedMotionPreference();
    const accessibleName = rest['aria-label'] ?? rest.accessibilityLabel ?? rowAccessibleName;

    return (
        <HappierSwitch
            value={value === true}
            onValueChange={onValueChange ?? undefined}
            disabled={pending || disabled || undefined}
            size={compact ? 'compact' : 'default'}
            colors={{
                trackOn: paint.trackOn.color,
                trackOff: paint.trackOff.color,
                thumb: paint.thumb.color,
                thumbOff: paint.thumbOff.color,
                focusRing: paint.focusRing.color,
            }}
            accessibilityLabel={accessibleName}
            accessibilityHint={rest.accessibilityHint}
            reducedMotion={reducedMotion}
            nativeID={rest.nativeID}
            testID={rest.testID}
            hitReach={hitReach}
            presentational={pending || rowOwnsSwitch}
            controlRef={controlRef}
            // App callers pass React Native styles (layout only); the shared control keeps its own box over them.
            style={[style, pending ? { visibility: 'hidden' } : undefined] as HappierSwitchProps['style']}
        />
    );
});

// The row owns this switch's press when it is a row's accessory (see `readItemRowSwitch`).
(Switch as unknown as Record<symbol, unknown>)[ITEM_ROW_SWITCH] = true;
