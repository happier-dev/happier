import * as React from 'react';
import { Platform } from 'react-native';
import { markPointerTooltipShown, usePointerTooltipShown, useTooltipTiming } from './tooltipTiming';
import { useKeyboardShortcutHintsShown } from '@/keyboard/shortcutLabels';

type TooltipComponent = typeof import('./AnchoredTooltip').default;

type DeferredAnchoredTooltipProps = React.ComponentProps<TooltipComponent> & Readonly<{
    /** Existing trigger interaction state; a later hover/focus retries a failed fetch. */
    activationKey: string;
    hovered?: boolean;
    focused?: boolean;
    /** Explicit disabled-reason readout, like native long press, answers immediately. */
    immediate?: boolean;
}>;

/** Optional tooltip loading stays local; the module loader owns successful import caching. */
export function DeferredAnchoredTooltip({ hovered = true, focused = false, immediate = false, ...props }: DeferredAnchoredTooltipProps) {
    const pointer = Platform.OS === 'web' && hovered;
    const ready = useTooltipTiming(pointer, Platform.OS !== 'web' || focused || immediate);
    return ready ? <LoadedAnchoredTooltip {...props} hovered={pointer} /> : null;
}

function LoadedAnchoredTooltip({ activationKey, hovered, ...tooltipProps }: Omit<DeferredAnchoredTooltipProps, 'focused' | 'immediate'>) {
    // The held keys are the help while they show; only a mounted tooltip subscribes to that fact.
    const heldHintsShown = useKeyboardShortcutHintsShown();
    const pointerTooltipShown = usePointerTooltipShown();
    const [Component, setComponent] = React.useState<TooltipComponent | null>(null);
    React.useEffect(() => {
        if (Component) return;
        let active = true;
        void import('./AnchoredTooltip').then(
            (module) => { if (active) setComponent(() => module.default); },
            (error: unknown) => { console.warn('[Tooltip] Failed to load tooltip', error); },
        );
        return () => { active = false; };
    }, [activationKey, Component]);
    React.useEffect(() => {
        if (Component && !heldHintsShown && hovered) return markPointerTooltipShown();
        return undefined;
    }, [Component, heldHintsShown, hovered]);
    // Keyboard focus keeps its help only while no pointer tooltip is presented elsewhere.
    return Component && !heldHintsShown && (hovered || !pointerTooltipShown) ? <Component {...tooltipProps} /> : null;
}
